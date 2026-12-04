package main

import (
	"container/list"
	"encoding/json"
	"log"
	"os"
	"runtime"
	"sort"
	"sync"
	"sync/atomic"
	"syscall"
	"time"

	"b1cspike/wire"
)

// node is one entry of the daemon's tree (plan section 6.3.7). Node ids are the daemon's; the runner never sees one.
type node struct {
	id       uint64
	parent   *node
	name     string
	a        wire.Attr // attributes, file id and generation, as the ordered stream last gave them
	target   string
	children map[string]*node // nil unless a directory
	sorted   []string         // the children's names in order, until the directory changes
	// truncByCreate: this daemon's CREATE with O_TRUNC left the file empty at createGen, and no SETATTR came since.
	truncByCreate bool
	createGen     wire.Attr
	gone          bool

	data    []byte // a small file's whole contents
	hasData bool
	dataGen wire.Attr
	lru     *list.Element
	chunks  map[uint32]*chunk // a large file's contents, 1 MiB each
	lastChk int64
	fetch   chan struct{} // closed when the fetch in flight for this file's contents ends

	kernelUntil int64 // until when gVisor may still serve the entry or attributes last given (the daemon's clock)

	pending int           // write-behind: queued changes not yet acknowledged
	werr    syscall.Errno // write-behind: the first error among them
}

type chunk struct {
	b    []byte
	gen  wire.Attr
	lru  *list.Element
	wait chan struct{} // non-nil while its READ is in flight
}

type lruEnt struct {
	n     *node
	chunk int64 // -1: the whole small file
	size  int
}

func (n *node) isDir() bool { return n.children != nil }

func (n *node) path() []string {
	depth := 0
	for p := n; p.parent != nil; p = p.parent {
		depth++
	}
	out := make([]string, depth)
	for p := n; p.parent != nil; p = p.parent {
		depth--
		out[depth] = p.name
	}
	return out
}

type call struct {
	op      uint16
	t0      time.Time
	done    chan struct{}
	errno   syscall.Errno
	onReply func(m *wire.Msg, d *wire.Dec, errno syscall.Errno) // runs in stream order, under fs.mu
}

type latency struct {
	Count   int64
	TotalMs float64
	MaxMs   float64
	samples []float32
}

func (l *latency) add(d time.Duration) {
	ms := float64(d) / 1e6
	l.Count++
	l.TotalMs += ms
	if ms > l.MaxMs {
		l.MaxMs = ms
	}
	if len(l.samples) < 200000 {
		l.samples = append(l.samples, float32(ms))
	}
}

func (l *latency) summary() map[string]any {
	s := append([]float32(nil), l.samples...)
	sort.Slice(s, func(i, j int) bool { return s[i] < s[j] })
	q := func(p float64) float32 {
		if len(s) == 0 {
			return 0
		}
		return s[int(float64(len(s)-1)*p)]
	}
	return map[string]any{"count": l.Count, "totalMs": round1(l.TotalMs), "p50Ms": q(0.5), "p95Ms": q(0.95), "maxMs": round1(l.MaxMs)}
}

func round1(v float64) float64 { return float64(int64(v*100+0.5)) / 100 }

// conn is the daemon's end of the stream.
type conn struct {
	out    *wire.Writer
	nextID uint64
	floor  uint64
	calls  map[uint64]*call
	acked  map[uint64]bool
	callMu sync.Mutex
	dead   atomic.Bool
}

func (f *FS) now() int64 { return int64(time.Since(f.start)) }

// send queues one request for the runner. onReply runs on the reader goroutine, in stream order, with fs.mu held.
func (f *FS) send(op uint16, flags uint32, body, data []byte, onReply func(*wire.Msg, *wire.Dec, syscall.Errno)) *call {
	c := &call{op: op, t0: time.Now(), done: make(chan struct{}), onReply: onReply}
	f.c.callMu.Lock()
	f.c.nextID++
	id := f.c.nextID
	f.c.calls[id] = c
	floor := f.c.floor
	f.c.callMu.Unlock()
	if f.c.dead.Load() {
		c.errno = syscall.EIO
		close(c.done)
		return c
	}
	_ = f.c.out.Send(&wire.Msg{Type: wire.TRequest, Op: op, Flags: flags, ID: id, Floor: floor, Seq: f.seq.Load(), Body: body, Data: data})
	return c
}

// roundTrip sends one request and waits for the runner's reply: the kernel's answer follows it (F6).
// An interrupt ends the wait of a non-mutating request at once (section 6.4.4).
func (f *FS) roundTrip(cancel <-chan struct{}, op uint16, flags uint32, body, data []byte, onReply func(*wire.Msg, *wire.Dec, syscall.Errno)) syscall.Errno {
	c := f.send(op, flags, body, data, onReply)
	if wire.Mutating(op) {
		<-c.done
		return c.errno
	}
	select {
	case <-c.done:
		return c.errno
	case <-cancel:
		atomic.AddInt64(&f.st.interrupted, 1)
		return syscall.EINTR
	}
}

// readLoop applies everything the runner sends, in order: replies, the change stream, PONG, BARRIER.
func (f *FS) readLoop(r *wire.Reader) {
	for {
		m, err := r.Read()
		if err != nil {
			log.Printf("stream ended: %v", err)
			f.c.dead.Store(true)
			f.c.callMu.Lock()
			for id, c := range f.c.calls {
				c.errno = syscall.EIO
				close(c.done)
				delete(f.c.calls, id)
			}
			f.c.callMu.Unlock()
			f.freshMu.Lock()
			f.freshCond.Broadcast()
			f.freshMu.Unlock()
			return
		}
		switch m.Type {
		case wire.TReply:
			f.c.callMu.Lock()
			c := f.c.calls[m.ID]
			last := m.Flags&wire.FMore == 0
			if c != nil && last {
				delete(f.c.calls, m.ID)
				f.c.acked[m.ID] = true
				for f.c.acked[f.c.floor] {
					delete(f.c.acked, f.c.floor)
					f.c.floor++
				}
			}
			f.c.callMu.Unlock()
			if c == nil {
				continue
			}
			d := wire.Dec{B: m.Body}
			errno := syscall.Errno(d.U32())
			f.mu.Lock()
			if c.onReply != nil {
				c.onReply(m, &d, errno)
			}
			if last {
				f.st.rt[c.op].add(time.Since(c.t0))
			}
			f.mu.Unlock()
			if last {
				c.errno = errno
				close(c.done)
			}
		case wire.TChange:
			f.mu.Lock()
			f.applyChange(m)
			f.mu.Unlock()
			f.seq.Store(m.Seq)
		case wire.TTrust:
			f.mu.Lock()
			f.untrusted = m.Flags&wire.FOff != 0
			if f.untrusted {
				f.st.trustOff++
				f.trustOffAt = time.Now()
			} else {
				f.st.untrustedMs += float64(time.Since(f.trustOffAt)) / 1e6
			}
			f.mu.Unlock()
		case wire.TPong:
			now := f.now()
			f.mu.Lock()
			f.st.ping.add(time.Duration(now - int64(m.ID)))
			f.mu.Unlock()
			for {
				old := f.newestP.Load()
				if int64(m.ID) <= old || f.newestP.CompareAndSwap(old, int64(m.ID)) {
					break
				}
			}
			f.freshMu.Lock()
			f.freshCond.Broadcast()
			f.freshMu.Unlock()
		case wire.TBarrier:
			// Section 6.3.8: the changes before it are applied (stream order); now wait until gVisor can no longer
			// hold an entry or attributes older than them, at most t_k, then answer.
			f.mu.Lock()
			wait := time.Duration(f.barrierUntil - f.now())
			f.mu.Unlock()
			go func(id uint64) {
				if wait > 0 {
					time.Sleep(wait)
				}
				f.mu.Lock()
				f.st.barriers++
				if wait > 0 {
					f.st.barrierWaitMs += float64(wait) / 1e6
				}
				f.mu.Unlock()
				_ = f.c.out.Send(&wire.Msg{Type: wire.TBarrier, ID: id})
			}(m.ID)
		case wire.TDrain:
			go func(id uint64) {
				f.mu.Lock()
				for f.pendingMut > 0 {
					f.wbCond.Wait()
				}
				f.mu.Unlock()
				_ = f.c.out.Send(&wire.Msg{Type: wire.TDrain, ID: id})
			}(m.ID)
		}
	}
}

// pingLoop is freshness (section 6.3.8): a PING with the daemon's clock every 250 ms.
func (f *FS) pingLoop() {
	for !f.c.dead.Load() {
		_ = f.c.out.Send(&wire.Msg{Type: wire.TPing, ID: uint64(f.now())})
		time.Sleep(f.cfg.pingEvery)
	}
}

// fresh holds an answer from the tree or the contents until the view is at most maxAge old: within maxAge of the
// newest PING the daemon holds a PONG for. No clock is compared across the link.
func (f *FS) fresh() {
	age := f.now() - f.newestP.Load()
	if age > int64(f.cfg.maxAge) {
		t0 := time.Now()
		f.freshMu.Lock()
		for f.now()-f.newestP.Load() > int64(f.cfg.maxAge) && !f.c.dead.Load() {
			f.freshCond.Wait()
		}
		f.freshMu.Unlock()
		w := time.Since(t0)
		atomic.AddInt64(&f.st.freshWaits, 1)
		atomic.AddInt64(&f.st.freshWaitNs, int64(w))
		for {
			old := atomic.LoadInt64(&f.st.freshWaitMaxNs)
			if int64(w) <= old || atomic.CompareAndSwapInt64(&f.st.freshWaitMaxNs, old, int64(w)) {
				break
			}
		}
		age = f.now() - f.newestP.Load()
	}
	if age > atomic.LoadInt64(&f.st.maxViewAgeNs) {
		atomic.StoreInt64(&f.st.maxViewAgeNs, age)
	}
}

// applyChange updates the tree from one CHANGE batch. The caller holds f.mu.
func (f *FS) applyChange(m *wire.Msg) {
	d := wire.Dec{B: m.Body}
	now := f.now()
	for len(d.B) > 0 && d.Err == nil {
		p := d.Path()
		present := d.U8() == 1
		var a wire.Attr
		target := ""
		if present {
			a = d.Attr()
			if a.Mode&syscall.S_IFMT == syscall.S_IFLNK {
				target = d.Str()
			}
		}
		if d.Err != nil || len(p) == 0 {
			break
		}
		f.st.changeRecs++
		parent := f.root
		for _, c := range p[:len(p)-1] {
			if parent = parent.children[c]; parent == nil {
				break
			}
		}
		if parent == nil || !parent.isDir() {
			continue
		}
		name := p[len(p)-1]
		child := parent.children[name]
		if !present {
			if child != nil && child.pending == 0 {
				f.noteKernel(child, now)
				f.markGone(child)
				f.st.changeApplied++
			}
			continue
		}
		if child != nil && child.pending > 0 {
			continue // a queued change of the sandbox's own is newer than this
		}
		if child != nil && (child.a.Ino != a.Ino || child.a.Dev != a.Dev || child.a.Mode&syscall.S_IFMT != a.Mode&syscall.S_IFMT) {
			f.noteKernel(child, now)
			f.markGone(child) // replaced on the runner: another object under the same name
			child = nil
		}
		if child == nil {
			f.addNode(parent, name, a, target)
			f.st.changeApplied++
			continue
		}
		if !child.a.SameGen(a) || child.a.Mode != a.Mode || child.a.Nlink != a.Nlink || child.target != target {
			f.noteKernel(child, now)
			child.a, child.target = a, target
			f.st.changeApplied++
			// A new generation drops the cached contents: validity is the generation they were read at.
			if child.hasData && !child.dataGen.SameGen(a) {
				f.dropData(child)
			}
		}
	}
}

// noteKernel records until when gVisor may still serve what it was last given for a node that just changed.
func (f *FS) noteKernel(n *node, now int64) {
	if n.kernelUntil > now && n.kernelUntil > f.barrierUntil {
		f.barrierUntil = n.kernelUntil
	}
}

func (f *FS) addNode(parent *node, name string, a wire.Attr, target string) *node {
	f.nextNode++
	n := &node{id: f.nextNode, parent: parent, name: name, a: a, target: target, lastChk: -2}
	if a.Mode&syscall.S_IFMT == syscall.S_IFDIR {
		n.children = map[string]*node{}
	}
	f.nodes = append(f.nodes, n)
	if parent != nil {
		parent.children[name] = n
		parent.sorted = nil
	}
	f.st.entries++
	return n
}

func (f *FS) markGone(n *node) {
	if n.parent != nil && n.parent.children[n.name] == n {
		delete(n.parent.children, n.name)
		n.parent.sorted = nil
	}
	var rec func(x *node)
	rec = func(x *node) {
		x.gone = true
		f.dropData(x)
		f.st.entries--
		for _, c := range x.children {
			rec(c)
		}
	}
	rec(n)
}

// Contents cache (section 6.3.7): least recently used goes first, within the budget.
func (f *FS) touch(e *list.Element) { f.lru.MoveToBack(e) }

func (f *FS) cacheAdd(n *node, chunkIdx int64, size int) *list.Element {
	e := f.lru.PushBack(&lruEnt{n, chunkIdx, size})
	f.cacheBytes += int64(size)
	for f.cacheBytes > f.cfg.contentsBudget && f.lru.Len() > 1 {
		front := f.lru.Front()
		if front == e {
			break
		}
		le := front.Value.(*lruEnt)
		if le.chunk < 0 {
			le.n.data, le.n.hasData, le.n.lru = nil, false, nil
		} else {
			delete(le.n.chunks, uint32(le.chunk))
		}
		f.lru.Remove(front)
		f.cacheBytes -= int64(le.size)
		f.st.evictions++
	}
	return e
}

func (f *FS) dropData(n *node) {
	if n.lru != nil {
		f.cacheBytes -= int64(n.lru.Value.(*lruEnt).size)
		f.lru.Remove(n.lru)
		n.lru = nil
	}
	n.data, n.hasData = nil, false
	for i, c := range n.chunks {
		if c.lru != nil {
			f.cacheBytes -= int64(c.lru.Value.(*lruEnt).size)
			f.lru.Remove(c.lru)
		}
		if c.wait == nil {
			delete(n.chunks, i)
		} else {
			c.b, c.lru = nil, nil
		}
	}
}

func (f *FS) setData(n *node, data []byte, gen wire.Attr) {
	f.dropData(n)
	n.data, n.hasData, n.dataGen = data, true, gen
	n.lru = f.cacheAdd(n, -1, len(data)+64)
}

type stats struct {
	fuse           [opCount]int64 // requests from gVisor, by opcode
	fuseNs         [opCount]int64 // time inside the daemon's handler
	rt             [32]latency    // round trips to the runner, by op
	ping           latency
	interrupted    int64
	inflight       int64 // requests from gVisor in the daemon's hands now
	maxInflight    int64
	freshWaits     int64
	freshWaitNs    int64
	freshWaitMaxNs int64
	maxViewAgeNs   int64
	hits, misses   int64
	hitBytes       int64
	evictions      int64
	entries        int64
	changeRecs     int64
	changeApplied  int64
	barriers       int64
	barrierWaitMs  float64
	trustOff       int64
	untrustedMs    float64
	answeredMut    int64 // mutating requests answered to the kernel with success
	ackedMut       int64 // mutating requests whose REPLY from the runner has arrived
	wbErrors       int64
	treeLoadMs     float64
	treeBytes      int64
	writeSizes     map[int]int64
	setattrKinds   map[string]int64 // what each SETATTR asked for
	elided         int64            // SETATTRs answered from the CREATE's reply (-elide-create-trunc)
}

func (f *FS) statsJSON() []byte {
	var ms runtime.MemStats
	runtime.ReadMemStats(&ms)
	f.mu.Lock()
	defer f.mu.Unlock()
	fuse, fuseUs := map[string]int64{}, map[string]float64{}
	var total, totalNs int64
	for i := 0; i < opCount; i++ {
		if n := atomic.LoadInt64(&f.st.fuse[i]); n > 0 {
			fuse[opNames[i]] = n
			fuseUs[opNames[i]] = round1(float64(atomic.LoadInt64(&f.st.fuseNs[i])) / float64(n) / 1e3)
			total += n
			totalNs += atomic.LoadInt64(&f.st.fuseNs[i])
		}
	}
	rt := map[string]any{}
	var rts int64
	for op := range f.st.rt {
		if f.st.rt[op].Count > 0 {
			rt[wire.OpNames[uint16(op)]] = f.st.rt[op].summary()
			rts += f.st.rt[op].Count
		}
	}
	ws := map[string]int64{}
	for k, v := range f.st.writeSizes {
		ws[itoa(k)] = v
	}
	out := map[string]any{
		"variant": f.cfg.variant, "fuseRequests": fuse, "fuseRequestsTotal": total, "fuseHandlerMeanUs": fuseUs,
		"fuseHandlerTotalMs": round1(float64(totalNs) / 1e6),
		"runnerRoundTrips":   rt, "runnerRoundTripsTotal": rts,
		"ping":       f.st.ping.summary(),
		"bytesSent":  f.c.out.Sent,
		"bytesRecvd": f.rd.Received,
		"freshness": map[string]any{"waits": atomic.LoadInt64(&f.st.freshWaits),
			"waitTotalMs":  round1(float64(atomic.LoadInt64(&f.st.freshWaitNs)) / 1e6),
			"waitMaxMs":    round1(float64(atomic.LoadInt64(&f.st.freshWaitMaxNs)) / 1e6),
			"maxViewAgeMs": round1(float64(atomic.LoadInt64(&f.st.maxViewAgeNs)) / 1e6)},
		"contents": map[string]any{"hits": f.st.hits, "misses": f.st.misses, "bytes": f.cacheBytes,
			"budget": f.cfg.contentsBudget, "evictions": f.st.evictions},
		"tree": map[string]any{"entries": f.st.entries, "nodes": len(f.nodes), "loadMs": round1(f.st.treeLoadMs), "bytes": f.st.treeBytes},
		"change": map[string]any{"records": f.st.changeRecs, "applied": f.st.changeApplied, "barriers": f.st.barriers,
			"barrierWaitMs": round1(f.st.barrierWaitMs), "trustOff": f.st.trustOff, "untrustedMs": round1(f.st.untrustedMs)},
		"writeBehind": map[string]any{"answeredMutating": f.st.answeredMut, "ackedMutating": f.st.ackedMut,
			"pending": f.pendingMut, "errors": f.st.wbErrors},
		"interrupted":       atomic.LoadInt64(&f.st.interrupted),
		"maxRequestsAtOnce": atomic.LoadInt64(&f.st.maxInflight),
		"writeSizes":        ws,
		"setattrKinds":      f.st.setattrKinds, "setattrElided": f.st.elided,
		"memory": map[string]any{"heapAllocMiB": round1(float64(ms.HeapAlloc) / (1 << 20)), "heapSysMiB": round1(float64(ms.HeapSys) / (1 << 20)),
			"sysMiB": round1(float64(ms.Sys) / (1 << 20)), "rssMiB": rssMiB()},
	}
	b, _ := json.Marshal(out)
	return b
}

func (f *FS) resetStats() {
	f.mu.Lock()
	entries, load, tb := f.st.entries, f.st.treeLoadMs, f.st.treeBytes
	for i := range f.st.fuse {
		atomic.StoreInt64(&f.st.fuse[i], 0)
		atomic.StoreInt64(&f.st.fuseNs[i], 0)
	}
	f.st.rt = [32]latency{}
	f.st.ping = latency{}
	f.st.hits, f.st.misses, f.st.evictions, f.st.changeRecs, f.st.changeApplied = 0, 0, 0, 0, 0
	f.st.barriers, f.st.barrierWaitMs, f.st.answeredMut, f.st.ackedMut, f.st.wbErrors = 0, 0, 0, 0, 0
	f.st.writeSizes = map[int]int64{}
	f.st.setattrKinds = map[string]int64{}
	f.st.elided = 0
	atomic.StoreInt64(&f.st.freshWaits, 0)
	atomic.StoreInt64(&f.st.freshWaitNs, 0)
	atomic.StoreInt64(&f.st.freshWaitMaxNs, 0)
	atomic.StoreInt64(&f.st.maxViewAgeNs, 0)
	atomic.StoreInt64(&f.st.maxInflight, 0)
	f.st.entries, f.st.treeLoadMs, f.st.treeBytes = entries, load, tb
	f.mu.Unlock()
}

func itoa(v int) string {
	b, _ := json.Marshal(v)
	return string(b)
}

func rssMiB() float64 {
	b, err := os.ReadFile("/proc/self/statm")
	if err != nil {
		return 0
	}
	var size, rss int64
	_, _ = sscan2(string(b), &size, &rss)
	return round1(float64(rss*4096) / (1 << 20))
}
