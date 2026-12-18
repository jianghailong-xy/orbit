package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math/bits"
	"net"
	"os"
	"time"

	"golang.org/x/sys/unix"
)

// Where a FUSE request's time goes in the daemon (fuse-optimization plan, phase 0):
//
//	local   everything the daemon did itself, including waiting for its own lock
//	fresh   waiting in fresh() for a PONG under the freshness limit
//	room    waiting in begin() for room to send (requests in flight, bytes reserved)
//	runner  waiting for the runner's reply: the link both ways plus the runner's own time
//
// Each request to the runner is also timed from begin() to its last reply, by runner operation, so
// the runner's log (mountfs stats.go) can split "runner" into transit, queueing and disk.
// The totals are served as JSON on mountStatsSocket to any process of the sandbox, and by
// `ctl mount-stats`. They hold counts and durations only, never a path.

const mountStatsSocket = "@orbit-mount-stats"

// histBuckets matches the runner's histogram: bucket 0 counts under 2 µs, bucket i counts
// [2^i, 2^(i+1)) µs, and the last bucket counts everything above.
const histBuckets = 24

type latencyHist [histBuckets]uint64

func (h *latencyHist) add(d time.Duration) {
	us := uint64(max(d, 0) / time.Microsecond)
	i := 0
	if us > 1 {
		i = min(bits.Len64(us)-1, histBuckets-1)
	}
	h[i]++
}

type fuseTiming struct {
	Count    uint64      `json:"count"`
	TotalNs  int64       `json:"totalNs"`
	LocalNs  int64       `json:"localNs"`
	FreshNs  int64       `json:"freshNs"`
	RoomNs   int64       `json:"roomNs"`
	RunnerNs int64       `json:"runnerNs"`
	Hist     latencyHist `json:"hist"`
}

type rpcTiming struct {
	Count    uint64      `json:"count"`
	Prefetch uint64      `json:"prefetch"`
	RttNs    int64       `json:"rttNs"`
	Hist     latencyHist `json:"hist"`
}

type mountStats struct {
	started, opened time.Time // the daemon's start, and OPEN's arrival
	memoryLimit     int64
	fuse            [fRename2 + 1]fuseTiming
	rpc             [opBulkunlink + 1]rpcTiming

	pings, pingLapses uint64 // PONGs, and those that came after the freshness limit
	pingTime, pingMax time.Duration
	pingHist          latencyHist

	cacheHits, cacheMisses  uint64 // kernel READs answered from the contents cache, or not
	notKept, dropped        uint64 // READ replies not kept (unsettled), dropped (revision)
	bulkRequests, bulkNames uint64
	bulkAhead, bulkJoins    uint64 // BULKREADs for directories ahead of a walk (dirAhead); reads that waited for a file on its way
	bulkEarly               uint64 // reads answered on the waited file's chunk, before the rest of its BULKREAD
	handleHits, writesKept  uint64 // kernel READs answered from the handle's buffer; WRITEs kept (A7)
	folds, putsDropped      uint64 // W4: WRITEs and SETATTRs folded into a put; puts dropped with their UNLINK
	batches                 uint64 // W4: BULKWRITE and BULKUNLINK requests sent
	bytesUp, bytesDown      uint64 // whole messages to and from the runner
	treeLoad                time.Duration
	treeEntries             uint64
}

var fuseOpNames = map[uint32]string{fLookup: "LOOKUP", fGetattr: "GETATTR", fSetattr: "SETATTR",
	fReadlink: "READLINK", fSymlink: "SYMLINK", fMknod: "MKNOD", fMkdir: "MKDIR", fUnlink: "UNLINK",
	fRmdir: "RMDIR", fRename: "RENAME", fLink: "LINK", fOpen: "OPEN", fRead: "READ", fWrite: "WRITE",
	fStatfs: "STATFS", fRelease: "RELEASE", fFsync: "FSYNC", fSetxattr: "SETXATTR", fGetxattr: "GETXATTR",
	fListxattr: "LISTXATTR", fRemovexattr: "REMOVEXATTR", fFlush: "FLUSH", fInit: "INIT", fOpendir: "OPENDIR",
	fReaddir: "READDIR", fReleasedir: "RELEASEDIR", fFsyncdir: "FSYNCDIR", fAccess: "ACCESS", fCreate: "CREATE",
	fIoctl: "IOCTL", fFallocate: "FALLOCATE", fRename2: "RENAME2"}

var mountOpNames = [...]string{opTree: "TREE", opLookup: "LOOKUP", opGetattr: "GETATTR", opReadlink: "READLINK",
	opListdir: "LISTDIR", opOpen: "OPEN", opRead: "READ", opBulkread: "BULKREAD", opWrite: "WRITE",
	opCreate: "CREATE", opMkdir: "MKDIR", opSymlink: "SYMLINK", opUnlink: "UNLINK", opRmdir: "RMDIR",
	opRename: "RENAME", opSetattr: "SETATTR", opFsync: "FSYNC", opFsyncdir: "FSYNCDIR", opStatfs: "STATFS",
	opBulkwrite: "BULKWRITE", opBulkunlink: "BULKUNLINK"}

// called is a FUSE request answered, under mu. A call that never went through serveFuse has no start.
func (s *mountStats) called(k *fuseCall) {
	if k.start.IsZero() || int(k.op) >= len(s.fuse) {
		return
	}
	total := time.Since(k.start)
	t := &s.fuse[k.op]
	t.Count++
	t.TotalNs += int64(total)
	t.LocalNs += int64(total - k.fresh - k.room - k.runner)
	t.FreshNs += int64(k.fresh)
	t.RoomNs += int64(k.room)
	t.RunnerNs += int64(k.runner)
	t.Hist.add(total)
}

// answered is a request's last reply, under mu.
func (s *mountStats) answered(r *mountRPC) {
	if r.at.IsZero() || int(r.msg.Op) >= len(s.rpc) {
		return
	}
	rtt := time.Since(r.at)
	t := &s.rpc[r.msg.Op]
	t.Count++
	if r.prefetch {
		t.Prefetch++
	}
	t.RttNs += int64(rtt)
	t.Hist.add(rtt)
}

func (s *mountStats) ponged(rtt time.Duration) {
	s.pings++
	if rtt >= mountFreshness {
		s.pingLapses++
	}
	s.pingTime += rtt
	s.pingMax = max(s.pingMax, rtt)
	s.pingHist.add(rtt)
}

type mountStatsJSON struct {
	UptimeMs         int64                 `json:"uptimeMs"`
	MemoryLimitBytes int64                 `json:"memoryLimitBytes"`
	TreeBudgetBytes  int64                 `json:"treeBudgetBytes"`
	DataBudgetBytes  int64                 `json:"dataBudgetBytes"`
	TreeLoadMs       int64                 `json:"treeLoadMs"`
	TreeEntries      uint64                `json:"treeEntries"`
	Fuse             map[string]fuseTiming `json:"fuse"`
	Runner           map[string]rpcTiming  `json:"runner"`
	PongCount        uint64                `json:"pongCount"`
	PongLapses       uint64                `json:"pongLapses"`
	PongNs           int64                 `json:"pongNs"`
	PongMaxNs        int64                 `json:"pongMaxNs"`
	PongHist         latencyHist           `json:"pongHist"`
	CacheHits        uint64                `json:"cacheHits"`
	CacheMisses      uint64                `json:"cacheMisses"`
	ReadsNotKept     uint64                `json:"readsNotKept"`
	ReadsDropped     uint64                `json:"readsDropped"`
	HandleHits       uint64                `json:"handleHits"`
	WritesKept       uint64                `json:"writesKept"`
	DownRateBps      int64                 `json:"downRateBps"`
	DownRateTimed    bool                  `json:"downRateTimed"` // measured by the runner's send clock
	BulkRequests     uint64                `json:"bulkRequests"`
	BulkNames        uint64                `json:"bulkNames"`
	BulkAhead        uint64                `json:"bulkAhead"`
	BulkJoins        uint64                `json:"bulkJoins"`
	BulkEarly        uint64                `json:"bulkEarly"`
	BytesUp          uint64                `json:"bytesUp"`
	BytesDown        uint64                `json:"bytesDown"`
	// The write-behind journal's entries not yet applied or refused on the runner, and their bytes.
	JournalOps   int   `json:"journalOps"`
	JournalBytes int64 `json:"journalBytes"`
	// W4: changes folded into a new file's put, puts dropped with their UNLINK, batches sent.
	Folds       uint64 `json:"folds"`
	PutsDropped uint64 `json:"putsDropped"`
	Batches     uint64 `json:"batches"`
}

// statsJSON takes the daemon's totals. Called under mu.
func (d *mountDaemon) statsJSON() mountStatsJSON {
	s := &d.stats
	out := mountStatsJSON{UptimeMs: time.Since(s.started).Milliseconds(), MemoryLimitBytes: s.memoryLimit,
		TreeBudgetBytes: d.cache.treeBudget, DataBudgetBytes: d.cache.dataBudget,
		TreeLoadMs: s.treeLoad.Milliseconds(), TreeEntries: s.treeEntries,
		Fuse: map[string]fuseTiming{}, Runner: map[string]rpcTiming{},
		PongCount: s.pings, PongLapses: s.pingLapses, PongNs: int64(s.pingTime), PongMaxNs: int64(s.pingMax), PongHist: s.pingHist,
		CacheHits: s.cacheHits, CacheMisses: s.cacheMisses, ReadsNotKept: s.notKept, ReadsDropped: s.dropped,
		HandleHits: s.handleHits, WritesKept: s.writesKept, DownRateBps: int64(d.down.bps), DownRateTimed: d.down.timed,
		BulkRequests: s.bulkRequests, BulkNames: s.bulkNames, BulkAhead: s.bulkAhead, BulkJoins: s.bulkJoins, BulkEarly: s.bulkEarly,
		BytesUp: s.bytesUp, BytesDown: s.bytesDown,
		JournalOps: len(d.journal), JournalBytes: d.journalBytes, Folds: s.folds, PutsDropped: s.putsDropped, Batches: s.batches}
	for op, t := range s.fuse {
		if t.Count != 0 {
			name := fuseOpNames[uint32(op)]
			if name == "" {
				name = fmt.Sprint("OP", op)
			}
			out.Fuse[name] = t
		}
	}
	for op, t := range s.rpc {
		if t.Count != 0 {
			out.Runner[mountOpNames[op]] = t
		}
	}
	return out
}

// serveStats answers each connection with the totals and closes it, one connection at a time.
func (d *mountDaemon) serveStats(ln net.Listener) {
	for {
		c, err := ln.Accept()
		if err != nil {
			return
		}
		d.mu.Lock()
		st := d.statsJSON()
		d.mu.Unlock()
		b, _ := json.Marshal(st)
		_ = c.SetWriteDeadline(time.Now().Add(2 * time.Second))
		_, _ = c.Write(append(b, '\n'))
		c.Close()
	}
}

// listenStats opens the stats socket. A name already taken leaves the mount without stats,
// never without the mount.
func listenStats() net.Listener {
	ln, err := net.Listen("unix", mountStatsSocket)
	if err != nil {
		fmt.Fprintln(os.Stderr, "orbit-sandbox-init: mount stats:", err)
		return nil
	}
	return ln
}

// ctlMountStats is `ctl mount-stats`: the totals of this sandbox's mount daemon, from the
// daemon its record names.
func ctlMountStats(vol string, out, stderr io.Writer) int {
	fail := func(err error) int {
		fmt.Fprintln(stderr, "orbit-sandbox-init:", err)
		return exitRefused
	}
	dir, err := recordsDir(vol, false)
	if err != nil {
		if os.IsNotExist(err) {
			return fail(errMountGone)
		}
		return fail(err)
	}
	defer dir.Close()
	rs, err := records(dir)
	if err != nil {
		return fail(err)
	}
	pid := 0
	for _, r := range rs {
		if daemonAlive(r.PID, r.ID) {
			pid = r.PID
		}
	}
	if pid == 0 {
		return fail(errMountGone)
	}
	c, err := net.DialUnix("unix", nil, &net.UnixAddr{Net: "unix", Name: mountStatsSocket})
	if err != nil {
		return fail(err)
	}
	defer c.Close()
	raw, err := c.SyscallConn()
	if err != nil {
		return fail(err)
	}
	var cred *unix.Ucred
	var socketErr error
	if err = raw.Control(func(fd uintptr) { cred, socketErr = unix.GetsockoptUcred(int(fd), unix.SOL_SOCKET, unix.SO_PEERCRED) }); err != nil || socketErr != nil || cred == nil || int(cred.Pid) != pid {
		return fail(errors.New("the stats socket does not belong to the mount daemon"))
	}
	_ = c.SetReadDeadline(time.Now().Add(5 * time.Second))
	if _, err := io.Copy(out, io.LimitReader(c, 1<<20)); err != nil {
		return fail(err)
	}
	return 0
}
