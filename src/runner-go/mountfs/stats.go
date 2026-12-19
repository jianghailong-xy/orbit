package mountfs

import (
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"math/bits"
	"sync"
	"time"
)

// Where a request's time goes on the runner (fuse-optimization plan, phase 0). The daemon times
// the same requests from the other end; its round trip minus this side's queue, work and out-queue
// time is the link's share.
//
//	queue  from the frame's arrival to the start of its work: the slot, the token buckets,
//	       mutateMu and viewMu
//	work   the file system work itself (perform, a listing, git's configuration check)
//	out    the reply waiting in the stream's queue before the writer takes it (the last chunk
//	       of a chunked reply)

// HistBuckets is the size of a latency histogram: bucket 0 counts under 2 µs, bucket i counts
// [2^i, 2^(i+1)) µs, and the last bucket counts everything above.
const HistBuckets = 24

// Hist is a latency histogram in powers of two of a microsecond.
type Hist [HistBuckets]uint64

func (h *Hist) add(d time.Duration) {
	us := uint64(max(d, 0) / time.Microsecond)
	i := 0
	if us > 1 {
		i = min(bits.Len64(us)-1, HistBuckets-1)
	}
	h[i]++
}

// OpTiming is one operation's totals.
type OpTiming struct {
	Count   uint64 `json:"count"`
	QueueNs int64  `json:"queueNs"`
	WorkNs  int64  `json:"workNs"`
	OutNs   int64  `json:"outNs"`
	Hist    Hist   `json:"hist"` // queue + work
}

// Stats is what a mount's server measured over its life.
type Stats struct {
	MountID  string              `json:"mountId"`
	UptimeMs int64               `json:"uptimeMs"`
	Ops      map[string]OpTiming `json:"ops"`
	// The stream's queue: its peak, and how long it held the high-water mark or more (when
	// changes and PONGs are not produced).
	OutPeakBytes     int   `json:"outPeakBytes"`
	AboveHighWaterNs int64 `json:"aboveHighWaterNs"`
	// PING arrival to its PONG being queued: the drain and the queue in front of it.
	PongCount uint64 `json:"pongCount"`
	PongNs    int64  `json:"pongNs"`
	PongMaxNs int64  `json:"pongMaxNs"`
	PongHist  Hist   `json:"pongHist"`
	// Drains of the watcher: how many, how long, how many events.
	RefreshPassHist  Hist   `json:"refreshPassHist"`
	WalkStepHist     Hist   `json:"walkStepHist"`
	ViewLockWaitHist Hist   `json:"viewLockWaitHist"`
	Drains           uint64 `json:"drains"`
	DrainNs          int64  `json:"drainNs"`
	DrainEvents      uint64 `json:"drainEvents"`
}

var opNames = [...]string{OpTree: "TREE", OpLookup: "LOOKUP", OpGetattr: "GETATTR", OpReadlink: "READLINK",
	OpListdir: "LISTDIR", OpOpen: "OPEN", OpRead: "READ", OpBulkread: "BULKREAD", OpWrite: "WRITE",
	OpCreate: "CREATE", OpMkdir: "MKDIR", OpSymlink: "SYMLINK", OpUnlink: "UNLINK", OpRmdir: "RMDIR",
	OpRename: "RENAME", OpSetattr: "SETATTR", OpFsync: "FSYNC", OpFsyncdir: "FSYNCDIR", OpStatfs: "STATFS",
	OpBulkwrite: "BULKWRITE", OpBulkunlink: "BULKUNLINK"}

// serverStats is guarded by its own lock, so timing a request never waits on the server's.
type serverStats struct {
	mu                              sync.Mutex
	started                         time.Time
	ops                             [len(opNames)]OpTiming
	outPeak                         int
	aboveSince                      time.Time
	above                           time.Duration
	pongs                           uint64
	pongTime                        time.Duration
	pongHist                        Hist
	pongMax                         time.Duration
	refreshPass, walkStep, viewWait Hist
	drains                          uint64
	drainTime                       time.Duration
	drainEvents                     uint64
}

func (t *serverStats) op(op uint16, queue, work time.Duration) {
	if int(op) >= len(t.ops) {
		return
	}
	t.mu.Lock()
	o := &t.ops[op]
	o.Count++
	o.QueueNs += int64(queue)
	o.WorkNs += int64(work)
	o.Hist.add(queue + work)
	t.mu.Unlock()
}

// queued notes the stream's queue after it changed.
func (t *serverStats) queued(bytes int, now time.Time) {
	t.mu.Lock()
	t.outPeak = max(t.outPeak, bytes)
	switch {
	case bytes >= outHighWater && t.aboveSince.IsZero():
		t.aboveSince = now
	case bytes < outHighWater && !t.aboveSince.IsZero():
		t.above += now.Sub(t.aboveSince)
		t.aboveSince = time.Time{}
	}
	t.mu.Unlock()
}

// sent notes a message leaving the queue after it waited there.
func (t *serverStats) sent(wire []byte, waited time.Duration) {
	// The header (contract §2): type, version, op, flags.
	if len(wire) < 8 || wire[0] != MsgTypeReply || binary.BigEndian.Uint32(wire[4:])&FlagMore != 0 {
		return
	}
	op := binary.BigEndian.Uint16(wire[2:])
	if int(op) >= len(t.ops) {
		return
	}
	t.mu.Lock()
	t.ops[op].OutNs += int64(waited)
	t.mu.Unlock()
}

func (t *serverStats) ponged(d time.Duration) {
	t.mu.Lock()
	t.pongs++
	t.pongTime += d
	t.pongHist.add(d)
	t.pongMax = max(t.pongMax, d)
	t.mu.Unlock()
}

func (t *serverStats) sample(h *Hist, d time.Duration) {
	t.mu.Lock()
	h.add(d)
	t.mu.Unlock()
}

func (t *serverStats) drained(d time.Duration, events int) {
	t.mu.Lock()
	t.drains++
	t.drainTime += d
	t.drainEvents += uint64(events)
	t.mu.Unlock()
}

// Stats returns what this mount has measured so far.
func (s *Server) Stats() Stats {
	t := &s.stats
	now := time.Now()
	t.mu.Lock()
	defer t.mu.Unlock()
	above := t.above
	if !t.aboveSince.IsZero() {
		above += now.Sub(t.aboveSince)
	}
	out := Stats{MountID: hex.EncodeToString(s.cfg.MountID[:]), UptimeMs: now.Sub(t.started).Milliseconds(),
		Ops: map[string]OpTiming{}, OutPeakBytes: t.outPeak, AboveHighWaterNs: int64(above),
		PongCount: t.pongs, PongNs: int64(t.pongTime), PongMaxNs: int64(t.pongMax), PongHist: t.pongHist,
		RefreshPassHist: t.refreshPass, WalkStepHist: t.walkStep, ViewLockWaitHist: t.viewWait,
		Drains: t.drains, DrainNs: int64(t.drainTime), DrainEvents: t.drainEvents}
	for op, o := range t.ops {
		if o.Count != 0 {
			out.Ops[opNames[op]] = o
		}
	}
	return out
}

// logStats writes the mount's measurements to the runner's log as one JSON line.
func (s *Server) logStats() {
	b, err := json.Marshal(s.Stats())
	if err == nil {
		s.logf("mount stats: %s", b)
	}
}
