package main

import (
	"cmp"
	"crypto/hmac"
	"crypto/rand"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"slices"
	"strings"
	"sync"
	"time"

	"golang.org/x/sys/unix"
)

// ctl and the daemon exchange whole, length-prefixed messages. There is deliberately no frame kind
// on this socket. Only ctl constructs the supervisor frame headers seen by the apiserver.
func readMountWire(r io.Reader) ([]byte, error) { return readSizedWire(r, maxMessage) }

func readSizedWire(r io.Reader, limit uint32) ([]byte, error) {
	var h [4]byte
	if _, err := io.ReadFull(r, h[:]); err != nil {
		return nil, err
	}
	n := binary.BigEndian.Uint32(h[:])
	if n < mountHeaderSize || n > limit {
		return nil, protoErr(protoMalformed, "invalid message length %d", n)
	}
	b := make([]byte, n)
	_, err := io.ReadFull(r, b)
	return b, err
}

func writeMountWire(w io.Writer, b []byte) error {
	if len(b) <= 64<<10 {
		// One write, so a TLS stream (the direct path) sends one record, not a 4-byte one and then the rest.
		out := make([]byte, 4+len(b))
		binary.BigEndian.PutUint32(out, uint32(len(b)))
		copy(out[4:], b)
		_, err := w.Write(out)
		return err
	}
	var h [4]byte
	binary.BigEndian.PutUint32(h[:], uint32(len(b)))
	if _, err := w.Write(h[:]); err != nil {
		return err
	}
	_, err := w.Write(b)
	return err
}

func readMountMsg(r io.Reader) (*mountMessage, error) {
	b, err := readMountWire(r)
	if err != nil {
		return nil, err
	}
	return decodeMountMessage(b)
}

// Unproven peers only get the fixed-size handshake parser and allocation.
func readProof(r io.Reader, typ uint8) (*mountMessage, error) {
	b, err := readSizedWire(r, mountHeaderSize+56)
	if err != nil {
		return nil, err
	}
	if b[0] != typ {
		return nil, fmt.Errorf("unexpected handshake message")
	}
	return decodeMountMessage(b)
}

func writeMountMsg(w io.Writer, m *mountMessage) error {
	b, err := encodeMountMessage(m)
	if err != nil {
		return err
	}
	return writeMountWire(w, b)
}

const (
	mountFreshness  = 750 * time.Millisecond
	mountPingPeriod = 250 * time.Millisecond
	mountDrain      = 5 * time.Second
	prefetchBytes   = 8 << 20

	// What is asked for in loads is bounded by what the stream brings in loadWindow at its
	// measured rate, so a PONG behind it in the relay is never that much late (plan A1); between
	// minLoadBytes and maxLoadBytes. A 1 MiB read and its first read-ahead always fit.
	loadWindow   = 400 * time.Millisecond
	minLoadBytes = 2 << 20
	maxLoadBytes = 32 << 20
)

// downRate estimates the rate of the runner's stream toward the daemon (plan §6.3.7).
//
// From messages that carry the runner's send clock (contract v1, amendment 2026-12-18) it counts
// only the time the link spent carrying them. lag is the least arrival minus send clock of a
// message too small to take the link measurable time: the two clocks' offset plus the link's fixed
// delay. A message's send clock plus lag is when it was ready, the earliest the link could have
// begun to bring it. One ready after the message before it had arrived found the link idle and
// begins a stretch: the time before it was the runner's own, on its disk or its CPU. A stretch's
// link time runs from its first message's ready time to its last arrival, so a daemon slow to read
// what arrived makes the link look slower, never faster. Stretches of under stretchBytes say more
// of scheduling than of the link and are left out, so a runner slow to produce its replies leaves
// the rate where the last busy stretches put it. The rate is the median, by bytes, of the newest
// stretches that brought rateWindow bytes: a daemon that stalls now and then (descheduled, paging)
// slows the stretches it stalls by seconds, and a sum of bytes over time would let those few stand
// for the link, where a median moves only once they are half of what came.
//
// From messages without it (an older runner, or before the runner knows the daemon reads it), the
// time the stream spent bringing data while enough was asked for to keep it busy (loading) counts.
type downRate struct {
	bps float64

	// Without the send clock.
	bytes int
	busy  time.Duration
	last  time.Time

	// With it: durations since origin, on the daemon's clock.
	timed     bool // this stream's messages carry the send clock
	known     bool // lag has been measured
	origin    time.Time
	lag       time.Duration
	lagAt     time.Duration          // when lag last leaked
	prev      time.Duration          // the previous message's arrival
	start     time.Duration          // the stretch's first ready time
	run       int                    // the stretch's bytes
	kept      [keptStretches]stretch // the newest finished stretches, the nth at n%keptStretches
	stretches int                    // how many have finished
}

// stretch is a busy stretch of the link: what it brought and its link time.
type stretch struct {
	bytes int
	link  time.Duration
}

func (s stretch) bps() float64 { return float64(s.bytes) / s.link.Seconds() }

const (
	// A message of up to lagBytes takes the link a negligible time, even at 1 MB/s.
	lagBytes     = 512
	stretchBytes = 128 << 10
	// The rate is the median of the newest stretches that brought rateWindow bytes, at most
	// keptStretches of them besides the one going on. A link that slows down is followed once it
	// has brought half of rateWindow at its new rate: within about 2 s at 2 MB/s.
	rateWindow    = 8 << 20
	keptStretches = 16
	// lag rises by this much per second, for runner and daemon clocks that drift apart by up to
	// 50 ppm; any small message on an idle link brings it back down.
	lagLeak = 50e-6
)

// observeSent takes a message of n bytes stamped with the runner's send clock that arrived now.
func (r *downRate) observeSent(now time.Time, sent int64, n int) {
	if !r.timed {
		*r = downRate{bps: r.bps, timed: true, origin: now}
	}
	a := now.Sub(r.origin)
	gap := a - time.Duration(sent)
	r.lag += time.Duration(float64(a-r.lagAt) * lagLeak)
	r.lagAt = a
	if n <= lagBytes && (!r.known || gap < r.lag) {
		r.lag, r.known = gap, true
	}
	if !r.known {
		r.prev = a
		return
	}
	if ready := time.Duration(sent) + r.lag; ready >= r.prev {
		r.endStretch()
		r.start, r.run = ready, 0
	}
	r.run += n
	r.prev = a
	if r.run >= stretchBytes && a > r.start {
		r.bps = r.median(stretch{r.run, a - r.start}) // the stretch so far, beside the finished ones
	}
}

// endStretch keeps the stretch that ended, which the rate already counts as the one going on.
func (r *downRate) endStretch() {
	if r.run >= stretchBytes && r.prev > r.start {
		r.kept[r.stretches%keptStretches] = stretch{r.run, r.prev - r.start}
		r.stretches++
	}
}

// median is the rate in the middle, by bytes, of cur and the finished stretches before it, newest
// first, until they have brought rateWindow bytes.
func (r *downRate) median(cur stretch) float64 {
	var buf [keptStretches + 1]stretch
	s, total := append(buf[:0], cur), cur.bytes
	for i := 1; i <= min(r.stretches, keptStretches) && total < rateWindow; i++ {
		e := r.kept[(r.stretches-i)%keptStretches]
		s, total = append(s, e), total+e.bytes
	}
	slices.SortFunc(s, func(x, y stretch) int { return cmp.Compare(x.bps(), y.bps()) })
	acc := 0
	for _, e := range s[:len(s)-1] {
		if acc += e.bytes; 2*acc >= total {
			return e.bps()
		}
	}
	return s[len(s)-1].bps()
}

// untimed starts the send clock's measure again on a new stream, whose path and delay may differ.
func (r *downRate) untimed() { r.timed = false }

func (r *downRate) observe(now time.Time, n int, busy bool) {
	if busy && !r.last.IsZero() {
		r.busy += min(now.Sub(r.last), time.Second)
		r.bytes += n
		if r.busy >= 200*time.Millisecond {
			r.bps = 0.7*r.bps + 0.3*float64(r.bytes)/r.busy.Seconds()
			r.bytes, r.busy = 0, 0
		}
	}
	r.last = now
}

// loadBudget is the bound on the bytes loads may ask for at once.
func (d *mountDaemon) loadBudget() int {
	return min(max(int(d.down.bps*loadWindow.Seconds()), minLoadBytes), maxLoadBytes)
}

// aheadDepth is how many 1 MiB read-ahead chunks a sequential reader keeps on their way.
func (d *mountDaemon) aheadDepth() int {
	return max(d.loadBudget()/maxReadSize-1, 1)
}

type fuseCall struct {
	unique      uint64
	op          uint32
	interrupted bool
	rpc         *mountRPC
	mutations   []uint64 // keep their floor until the FUSE answer has been written

	start               time.Time     // read from the kernel (mount_stats.go)
	fresh, room, runner time.Duration // waited in fresh(), in begin() for room, and for replies
}

type rpcOptions struct {
	finish   func(*replyBody) // ordered with CHANGE, for completion including errors
	reserve  int              // possible bytes of READ/BULKREAD coming back
	prefetch bool
	chunk    func(*replyBody) // ordered with CHANGE, including the last chunk
	restart  func()           // discard partial per-request results when the runner starts it again
}

type mountRPC struct {
	msg mountMessage
	rpcOptions
	sent, canceled, done bool
	reply                *replyBody
	at                   time.Time       // queued for the stream (mount_stats.go)
	journal              *journalEntry   // non-nil for W3 write-behind journalled mutations
	batch                []*journalEntry // W4: the journal entries a BULKWRITE or BULKUNLINK carries
}

func (r *mountRPC) mutating() bool {
	switch r.msg.Op {
	case opCreate, opMkdir, opSymlink, opUnlink, opRmdir, opRename, opSetattr, opWrite, opBulkwrite, opBulkunlink:
		return true
	case opOpen:
		return r.msg.Body.(*requestBody).OpenTruncate
	}
	return false
}

func (r *mountRPC) load() bool {
	return r.msg.Op == opTree || r.msg.Op == opListdir || r.msg.Op == opBulkread || r.reserve > 0
}

type mountStream struct {
	net.Conn
	queue []mountMessage
	done  chan struct{}
}

type mountDaemon struct {
	mu                                     sync.Mutex
	cond                                   *sync.Cond
	cache                                  *mountCache
	id                                     [16]byte
	open                                   openBody
	now                                    func() time.Time
	stream                                 *mountStream
	seq, epoch, nextID                     uint64
	reqs                                   map[uint64]*mountRPC
	window                                 []uint64 // mutating ids from the lowest unanswered one onwards, including completed ids
	unanswered                             map[uint64]bool
	active                                 map[uint64]*fuseCall
	handles                                map[uint64]*mountHandle
	nextHandle                             uint64
	pings                                  map[int64]time.Time
	confirmed, lastHeard, lost, drainUntil time.Time
	refused, ended, accessEnosys           bool
	heardSincePing                         bool // a runner message arrived after the last PING went
	ready, end                             chan struct{}
	statfs                                 *statfsBody
	statfsAt, statfsRequestedAt            time.Time
	statfsAsked                            bool // a refresh of statfs is on the wire (mount_journal.go)
	noSpace                                bool // the runner answered ENOSPC since statfs was read: no room until the next reading
	proofs                                 chan struct{}
	stats                                  mountStats
	down                                   downRate
	walk                                   dirWalk // a reader going from directory to directory (dirAhead)
	heldBytes                              int64   // in handles' read buffers
	directMu                               sync.Mutex
	directLn                               net.Listener // the direct path's listener, once a grant opened it (§6.13)

	// W3 write-behind state (mount_journal.go)
	writeBehind       bool
	gitView           bool // the runner's TREE showed `.git` at the root: its read-only view (gitPath)
	dirRenames        int  // directory renames waiting on the runner: the journal takes nothing meanwhile
	journalMaxOps     int
	journalMaxBytes   int64
	journal           []*journalEntry
	journalNext       int
	journalSeq        uint64
	journalBytes      int64
	journalGrowBytes  int64
	journalNewEntries int64
	pendingPaths      map[string]int
	pendingDrains     []pendingDrain
	excludes          []daemonExclude
	lostFile          *os.File
	ledger            *mountLedger // mount_ledger.go
	unapplied         []unappliedEntry

	// W4 batches (mount_batch.go)
	batchOps        bool            // the runner's DRAIN(0) said it takes BULKWRITE and BULKUNLINK
	openPuts        []*journalEntry // puts still foldable
	journalInFlight int             // journal requests sent and not answered
	journalWaiters  int             // callers waiting on the journal: a drain, or room in it
	holdTimer       *time.Timer     // runs the pump when a held put's time is up
}

func newMountDaemon(id [16]byte, o openBody, limit int64) *mountDaemon {
	d := &mountDaemon{id: id, open: o, now: time.Now, cache: newMountCache(limit), epoch: 1, nextID: 1, down: downRate{bps: 16e6},
		reqs: make(map[uint64]*mountRPC), unanswered: make(map[uint64]bool), active: make(map[uint64]*fuseCall),
		handles: make(map[uint64]*mountHandle), pings: make(map[int64]time.Time), ready: make(chan struct{}),
		end: make(chan struct{}), proofs: make(chan struct{}, 4),
		journalMaxOps: journalMaxOpsDefault, journalMaxBytes: journalMaxBytesDefault,
		pendingPaths: make(map[string]int), excludes: parseDaemonExcludes(o.Excludes)}
	d.cond = sync.NewCond(&d.mu)
	d.cache.addLocals(o.Locals)
	d.stats.started, d.stats.memoryLimit = time.Now(), limit
	return d
}

func (d *mountDaemon) floor() uint64 {
	if len(d.window) > 0 {
		return d.window[0]
	}
	return d.nextID
}

func (d *mountDaemon) retire(id uint64) {
	delete(d.unanswered, id)
	for len(d.window) > 0 && !d.unanswered[d.window[0]] {
		d.window = d.window[1:]
	}
	d.cond.Broadcast()
}

func (d *mountDaemon) send(m mountMessage) {
	if d.stream == nil {
		return
	}
	if len(d.stream.queue) >= d.streamQueueLimit() {
		d.disconnect(d.stream)
		return
	}
	q := d.stream.queue
	if m.Type == msgTypePing || m.Type == msgTypeBarrier {
		// Only freshness control can pass queued messages. In particular all REQUESTs,
		// including reads, keep their admission order across the mutation id table.
		i := 0
		for i < len(q) && (q[i].Type == msgTypePing || q[i].Type == msgTypeBarrier) {
			i++
		}
		d.stream.queue = slices.Insert(q, i, m)
	} else {
		d.stream.queue = append(q, m)
	}
	d.cond.Broadcast()
}

func (d *mountDaemon) disconnect(st *mountStream) {
	if d.stream != st {
		return
	}
	st.Close()
	st.queue = nil
	d.stream = nil
	d.lost = d.now()
	d.confirmed = time.Time{}
	clear(d.pings)
	d.pendingDrains = nil
	d.cond.Broadcast()
}

func (d *mountDaemon) endLocked(reason uint8, message string) {
	if d.ended {
		return
	}
	d.ended = true
	d.unapplied = d.collectUnappliedLocked()
	d.persistUnappliedLocked()
	if len(d.unapplied) > 0 {
		message = formatEndWithUnapplied(message, d.unapplied)
	}
	if d.stream != nil {
		d.stream.queue = nil
		d.stream.SetWriteDeadline(time.Now().Add(250 * time.Millisecond))
		d.send(mountMessage{Type: msgTypeEnd, Body: &endBody{Reason: reason, Text: message}})
	}
	close(d.end)
	d.cond.Broadcast()
}

func (d *mountDaemon) terminate() {
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.drainUntil.IsZero() {
		d.drainUntil = d.now().Add(mountDrain)
		// From here no change enters the journal, so what it holds is a final upper bound of what
		// may go unapplied: kept now in case the daemon is killed before it ends by itself.
		if !d.ended {
			d.unapplied = d.collectUnappliedLocked()
			d.persistUnappliedLocked()
		}
	}
	if len(d.reqs) == 0 && len(d.journal) == 0 {
		d.endLocked(1, "The mount was unmounted.")
	}
	d.pumpJournal() // a drain to the end: nothing is held back any more (W4)
	d.cond.Broadcast()
}

func (d *mountDaemon) writer(st *mountStream) {
	defer close(st.done)
	d.mu.Lock()
	defer d.mu.Unlock()
	defer d.disconnect(st)
	for {
		for d.stream == st && len(st.queue) == 0 && !d.ended {
			d.cond.Wait()
		}
		if d.stream != st || len(st.queue) == 0 {
			return
		}
		m := st.queue[0]
		st.queue[0] = mountMessage{}
		st.queue = st.queue[1:]
		if m.Type == msgTypeRequest {
			r := d.reqs[m.ID]
			if r == nil {
				continue
			} // interrupted before this stream's write
			r.sent = true
		}
		m.Floor, m.Seq = d.floor(), d.seq // acknowledgements in wire order
		d.mu.Unlock()
		b, err := encodeMountMessage(&m)
		if err == nil {
			err = writeMountWire(st.Conn, b)
		}
		d.mu.Lock()
		d.stats.bytesUp += uint64(len(b))
		if err != nil || m.Type == msgTypeEnd {
			return
		}
	}
}

// Called under mu. Old readers check the stream's identity under this same lock before applying
// anything. The writer gets the ordered resend before new calls can acquire an id.
func (d *mountDaemon) attach(c net.Conn, epoch uint64) *mountStream {
	if d.stream != nil {
		d.disconnect(d.stream)
	}
	st := &mountStream{Conn: c, done: make(chan struct{})}
	d.stream, d.epoch, d.lost, d.lastHeard = st, epoch, time.Time{}, d.now()
	d.down.untimed()
	d.confirmed = time.Time{}
	var ids []uint64
	for id := range d.reqs {
		ids = append(ids, id)
	}
	slices.Sort(ids)
	for _, id := range ids {
		r := d.reqs[id]
		if r.restart != nil {
			r.restart()
		}
		d.send(r.msg)
		if r.canceled {
			d.send(mountMessage{Type: msgTypeCancel, Body: &struct{}{}, ID: id})
		}
	}
	d.pumpJournal()
	go d.writer(st)
	go d.reader(st)
	d.cond.Broadcast()
	return st
}

func (d *mountDaemon) start(c net.Conn, received time.Time) {
	d.mu.Lock()
	d.stats.opened = received
	d.attach(c, 1)
	d.send(mountMessage{Type: msgTypeReady, Body: &readyBody{T2: received.UnixNano(), T3: d.now().UnixNano()}})
	d.loadTree()
	d.mu.Unlock()
	go func() {
		t := time.NewTicker(mountPingPeriod)
		defer t.Stop()
		for {
			select {
			case <-d.end:
				return
			case <-t.C:
				d.mu.Lock()
				d.tick()
				d.mu.Unlock()
			}
		}
	}()
}

func (d *mountDaemon) tick() {
	now := d.now()
	d.cache.barrierDelay(now) // release expired kernel references even without barriers
	switch {
	case d.ended:
		return
	case !d.drainUntil.IsZero() && (len(d.reqs) == 0 && len(d.journal) == 0 || !now.Before(d.drainUntil)):
		d.endLocked(1, "The mount was unmounted.")
	case d.expired(now):
		d.endLocked(2, "The runner did not reattach within the mount's time limit.")
	// Four unanswered PINGs are enough for freshness. They are also the runner's only sign of
	// life (10 s), so while the runner's messages keep arriving, its PONGs are queued behind them
	// (a long TREE on a slow relay) and the daemon goes on pinging, up to what the runner accepts.
	case d.stream != nil && (len(d.pings) < 4 || d.heardSincePing && len(d.pings) < maxWaitingPings):
		p := now.UnixNano()
		d.pings[p] = now
		d.heardSincePing = false
		d.send(mountMessage{Type: msgTypePing, Body: &pingBody{Clock: p}})
	// The runner takes no more unanswered PINGs, and its PONGs are still behind what it sends: a TREE that
	// this sandbox takes slowly can hold them for longer than the runner's 10 s. What it sends still arrives,
	// so the daemon says it is alive without asking for an answer: a BARRIER the runner never asked for
	// (its ids start at 1), which every runner reads and drops.
	case d.stream != nil && d.heardSincePing:
		d.heardSincePing = false
		d.send(mountMessage{Type: msgTypeBarrier, Body: &struct{}{}})
	}
	if len(d.journal) != 0 {
		d.refreshStatfs(now)
	}
}

func (d *mountDaemon) expired(now time.Time) bool {
	base := d.lost
	if base.IsZero() {
		base = d.lastHeard
	}
	return !base.IsZero() && !now.Before(base.Add(time.Duration(d.open.L)*time.Second))
}

func (d *mountDaemon) fresh(k *fuseCall) unix.Errno {
	var waiting time.Time
	defer func() {
		if k != nil && !waiting.IsZero() {
			k.fresh += time.Since(waiting)
		}
	}()
	for {
		if d.ended || !d.drainUntil.IsZero() {
			return unix.EIO
		}
		if k != nil && k.interrupted {
			return unix.EINTR
		}
		if !d.confirmed.IsZero() && d.now().Sub(d.confirmed) < mountFreshness {
			return 0
		}
		if waiting.IsZero() {
			waiting = time.Now()
		}
		d.cond.Wait()
	}
}

func (d *mountDaemon) roomFor(r *mountRPC) bool {
	if len(d.reqs) >= d.maxInFlight() || r.mutating() && len(d.window) >= d.idWindow() {
		return false
	}
	var writes, loads, bytes int
	for _, pending := range d.reqs {
		if pending.msg.Op == opWrite {
			writes++
		}
		if pending.load() {
			loads++
			bytes += pending.reserve
		}
	}
	return (r.msg.Op != opWrite || writes < 8) && (!r.load() || loads < 16 && (bytes == 0 || bytes+r.reserve <= d.loadBudget()))
}

func (d *mountDaemon) begin(k *fuseCall, op uint16, b *requestBody, opt rpcOptions) (*mountRPC, unix.Errno) {
	r := &mountRPC{msg: mountMessage{Type: msgTypeRequest, Op: op, Body: b}, rpcOptions: opt}
	var waiting time.Time
	defer func() {
		if k != nil && !waiting.IsZero() {
			k.room += time.Since(waiting)
		}
	}()
	for {
		if d.ended || !d.drainUntil.IsZero() {
			return nil, unix.EIO
		}
		if k != nil && k.interrupted {
			return nil, unix.EINTR
		}
		if d.stream != nil && d.roomFor(r) {
			break
		}
		if opt.prefetch {
			return nil, unix.EAGAIN
		} // never queue speculative work
		if waiting.IsZero() {
			waiting = time.Now()
		}
		d.cond.Wait()
	}
	if opt.prefetch {
		r.msg.Flags = flagPrefetch
	}
	id := d.nextID
	r.msg.ID = id
	r.at = time.Now()
	d.nextID++
	d.reqs[id] = r
	if k != nil {
		k.rpc = r
	}
	if r.mutating() {
		d.window = append(d.window, id)
		d.unanswered[id] = true
		k.mutations = append(k.mutations, id)
	}
	d.send(r.msg)
	d.cond.Broadcast()
	return r, 0
}

func (d *mountDaemon) request(k *fuseCall, op uint16, b *requestBody, opt rpcOptions) (*replyBody, unix.Errno) {
	r, err := d.begin(k, op, b, opt)
	if err != 0 {
		return nil, err
	}
	d.await(k, r)
	if k != nil {
		k.rpc = nil
	}
	if !r.done {
		return nil, unix.EIO
	}
	return r.reply, runnerErrno(r.reply.Errno)
}

// await waits for r's last reply, or the mount's end, and counts the wait as the caller's.
func (d *mountDaemon) await(k *fuseCall, r *mountRPC) {
	if r.done || d.ended {
		return
	}
	t := time.Now()
	for !r.done && !d.ended {
		d.cond.Wait()
	}
	if k != nil {
		k.runner += time.Since(t)
	}
}

// loading says whether at least 1 MiB the runner was asked for is on its way: the stream's rate,
// not the round trip, then decides when it arrives.
func (d *mountDaemon) loading() bool {
	bytes := 0
	for _, r := range d.reqs {
		if r.sent {
			bytes += r.reserve
		}
	}
	return bytes >= maxReadSize
}

func runnerErrno(e uint32) unix.Errno {
	if e == uint32(unix.ENOSYS) || e > 4095 {
		return unix.EIO
	}
	return unix.Errno(e)
}

func (d *mountDaemon) interrupt(k *fuseCall) {
	k.interrupted = true
	r := k.rpc
	if r != nil && !r.done {
		if !r.mutating() || !r.sent {
			delete(d.reqs, r.msg.ID)
			r.done, r.reply = true, &replyBody{Errno: uint32(unix.EINTR)}
			if d.stream != nil {
				d.stream.queue = slices.DeleteFunc(d.stream.queue, func(m mountMessage) bool { return m.Type == msgTypeRequest && m.ID == r.msg.ID })
			}
		}
		if r.sent && !r.canceled {
			r.canceled = true
			d.send(mountMessage{Type: msgTypeCancel, Body: &struct{}{}, ID: r.msg.ID})
		}
	}
	d.cond.Broadcast()
}

func (d *mountDaemon) reader(st *mountStream) {
	for {
		b, err := readMountWire(st.Conn)
		arrived := time.Now() // before the lock: what the daemon does meanwhile is not the link's time
		var m *mountMessage
		if err == nil {
			m, err = decodeMountMessage(b)
		}
		d.mu.Lock()
		if d.stream != st || d.ended {
			d.mu.Unlock()
			return
		}
		if err != nil {
			var pe *protocolError
			if errors.As(err, &pe) {
				d.endLocked(3, pe.Error())
			} else {
				d.disconnect(st)
			}
			d.mu.Unlock()
			return
		}
		d.lastHeard = d.now()
		d.heardSincePing = true
		d.stats.bytesDown += uint64(len(b))
		switch {
		case m.Flags&flagSent != 0:
			d.down.observeSent(arrived, m.Sent, len(b))
		case !d.down.timed:
			d.down.observe(arrived, len(b), d.loading())
		}
		if err := d.receive(st, m); err != nil {
			d.endLocked(3, err.Error())
		}
		d.cond.Broadcast()
		d.mu.Unlock()
	}
}

func (d *mountDaemon) receive(st *mountStream, m *mountMessage) error {
	c := d.cache
	switch m.Type {
	case msgTypeChange, msgTypeTrust:
		if m.Seq != d.seq+1 {
			c.resetTree()
			c.forgetTrust(nil)
			c.trustOverflow = false
			c.addLocals(d.open.Locals)
		}
		d.seq = m.Seq
		if m.Type == msgTypeChange {
			for _, ch := range m.Body.(*changeBody).Changes {
				if d.hasPendingPath(ch.Path) {
					continue
				}
				c.applyChange(ch)
			}
			c.addLocals(d.open.Locals)
		} else {
			b := m.Body.(*trustBody)
			p := strings.Join(b.Path, "/")
			c.setTrust(p, b.On)
			if b.On && len(b.Path) == 0 && c.rebuilding {
				c.finishTree()
			}
		}
	case msgTypeMode:
		d.refused = m.Body.(*modeBody).Refused
	case msgTypePong:
		p := m.Body.(*pingBody).Clock
		if at, ok := d.pings[p]; ok {
			d.stats.ponged(d.now().Sub(at))
			if at.After(d.confirmed) {
				d.confirmed = at
			}
			delete(d.pings, p)
		}
	case msgTypeBarrier:
		// A timer must not stop the ordered reader (in particular PONG or a mutation's ack).
		wait := c.barrierDelay(d.now())
		reply := mountMessage{Type: msgTypeBarrier, Body: &struct{}{}, ID: m.ID}
		if wait <= 0 {
			d.send(reply)
		} else {
			time.AfterFunc(wait, func() {
				d.mu.Lock()
				defer d.mu.Unlock()
				if !d.ended && d.stream == st {
					d.send(reply)
				}
			})
		}
	case msgTypeDrain:
		d.handleDrainMessage(st, m.ID, m.Seq)
	case msgTypeReply:
		r := d.reqs[m.ID]
		if r == nil {
			return nil
		} // interrupted read, or an old reply already delivered
		if m.Op != r.msg.Op {
			return fmt.Errorf("Reply %d has the wrong operation.", m.ID)
		}
		b := m.Body.(*replyBody)
		d.noteNoSpace(b)
		d.invalidateCreateReply(r, b)
		if b.Errno == errnoStale && b.Entry != nil {
			req := r.msg.Body.(*requestBody)
			p := req.Path
			if m.Op == opCreate {
				p = append(slices.Clone(req.Parent), req.Name)
			}
			c.put(p, *b.Entry, true, false)
		}
		if b.Errno == 0 && r.chunk != nil {
			r.chunk(b)
		}
		if m.Flags&flagMore != 0 && m.Op != opTree && m.Op != opListdir && m.Op != opBulkread {
			return fmt.Errorf("unexpected chunked reply")
		}
		if m.Flags&flagMore == 0 || b.Errno != 0 {
			if r.finish != nil {
				r.finish(b)
			}
			delete(d.reqs, m.ID)
			r.done, r.reply = true, b
			d.stats.answered(r)
			if r.journal != nil {
				d.finishJournalEntry(r.journal, b)
			}
			if r.batch != nil {
				d.finishJournalBatch(r, b)
			}
		}
	case msgTypeEnd:
		b := m.Body.(*endBody)
		d.endLocked(b.Reason, b.Text)
	default:
		return fmt.Errorf("Unexpected mount message type %d.", m.Type)
	}
	return nil
}

// Only the matching watcher echo may intervene between CREATE(O_TRUNC) and its one
// redundant SETATTR. Even a data-less FSYNC reply or a failed request consumes the mark.
func (d *mountDaemon) invalidateCreateReply(r *mountRPC, reply *replyBody) {
	b := r.msg.Body.(*requestBody)
	clearNode := func(n *mountNode) {
		if n != nil {
			n.createTrunc = false
		}
	}
	switch r.msg.Op {
	case opTree, opListdir, opStatfs: // successful entry-bearing chunks update the named nodes
	case opLookup, opCreate, opMkdir, opSymlink, opUnlink, opRmdir, opRename:
		if p := d.cache.find(b.Parent); p != nil {
			clearNode(p.children[b.Name])
		}
	case opBulkwrite, opBulkunlink:
		if p := d.cache.find(b.Path); p != nil {
			for _, x := range b.Puts {
				clearNode(p.children[x.Name])
			}
			for _, x := range b.Unlinks {
				clearNode(p.children[x.Name])
			}
		}
	case opBulkread:
		if p := d.cache.find(b.Path); p != nil {
			if reply.Errno != 0 {
				for _, x := range b.Names {
					clearNode(p.children[x.Name])
				}
			}
			for _, x := range reply.Bulk {
				clearNode(p.children[x.Name])
			}
		}
	default:
		clearNode(d.cache.find(b.Path))
	}
}

func (d *mountDaemon) loadTree() {
	count := 0
	_, err := d.begin(nil, opTree, &requestBody{}, rpcOptions{
		restart: func() { count = 0; d.cache.resetTree() },
		chunk: func(b *replyBody) {
			for _, pe := range b.Tree {
				if count == 0 && (len(pe.Path) != 0 || pe.Type != objTypeDir || pe.Kind != entryServed) {
					d.endLocked(3, "The TREE reply did not start with the root directory.")
					return
				}
				count++
				if len(pe.Path) == 1 && pe.Path[0] == ".git" && pe.Kind == entryServed && pe.Type == objTypeDir {
					d.gitView = true
				}
				d.cache.put(pe.Path, mountProtoEntry{Kind: pe.Kind, Type: pe.Type, Attrs: pe.Attrs, Gen: pe.Gen, Target: pe.Target, Errno: pe.Errno}, false, false)
			}
		},
		finish: func(r *replyBody) {
			if r.Errno == 0 && count != 0 && !d.ended {
				if !d.stats.opened.IsZero() {
					d.stats.treeLoad = time.Since(d.stats.opened)
				}
				d.stats.treeEntries = uint64(count)
				d.cache.finishTree()
				d.cache.addLocals(d.open.Locals)
				close(d.ready)
			} else {
				d.endLocked(3, "The runner could not load the worktree.")
			}
		},
	})
	if err != 0 {
		d.endLocked(3, "The runner could not load the worktree.")
	}
}

func (d *mountDaemon) listen(ln net.Listener) {
	for {
		c, err := ln.Accept()
		if err != nil {
			return
		}
		select {
		case d.proofs <- struct{}{}:
			go func() {
				defer func() { <-d.proofs }()
				if !d.prove(c) {
					c.Close()
				}
			}()
		default:
			c.Close()
		}
	}
}

func (d *mountDaemon) prove(c net.Conn) bool {
	start := time.Now()
	c.SetDeadline(start.Add(5 * time.Second))
	m, err := readProof(c, msgTypeHello)
	if err != nil || m.Type != msgTypeHello {
		return false
	}
	b := m.Body.(*helloBody)
	if b.MountID != d.id {
		return false
	}
	c.SetDeadline(start.Add(10 * time.Second))
	var nonce [32]byte
	if _, err := rand.Read(nonce[:]); err != nil {
		return false
	}
	d.mu.Lock()
	valid := !d.ended && !d.expired(d.now()) && m.ID > d.epoch
	proof := &proveBody{Nd: nonce, Macd: macDaemonProof(d.open.K[:], d.id[:], m.ID, b.Nr[:], nonce[:]), NextID: d.nextID}
	reply := mountMessage{Type: msgTypeProve, ID: m.ID, Floor: d.floor(), Seq: d.seq, Body: proof}
	d.mu.Unlock()
	if !valid || writeMountMsg(c, &reply) != nil {
		return false
	}
	a, err := readProof(c, msgTypeAccept)
	if err != nil || a.Type != msgTypeAccept || a.ID != m.ID {
		return false
	}
	want := macRunnerProof(d.open.K[:], d.id[:], m.ID, b.Nr[:], nonce[:])
	if !hmac.Equal(a.Body.(*acceptBody).Macr[:], want[:]) {
		return false
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.ended || d.expired(d.now()) || m.ID <= d.epoch {
		return false
	}
	c.SetDeadline(time.Time{})
	d.attach(c, m.ID)
	return true
}
