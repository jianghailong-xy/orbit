package mountfs

import (
	"context"
	"sync"
	"time"
)

// The runner's bounds (plan §4, §6.7.5). The daemon is untrusted, so every request it can make
// draws on one of these, and each is counted here, on the runner.

const (
	// The free-space floor: max(4 GiB, 5 % of the file system's size).
	floorMinBytes   = 4 << 30
	floorPercent    = 5
	floorStatEvery  = time.Second
	floorFreshAbove = 64 << 20 // a request adding more than this reads the file system first

	growthCapBytes = 10 << 30 // net growth per mount
	entryCap       = 250000   // net created entries per mount
	entryBytes     = 4 << 10  // what one created entry counts toward the growth cap

	// Operations a mount's requests may apply, counted per file: a BULKWRITE or BULKUNLINK draws one
	// per entry (W4, owner's decision of 2026-12-09 to relax §4; plan §3.4 W4 asks for 10,000/s).
	opsPerSecond, opsBurst           = 10000, 20000
	prefetchPerSecond, prefetchBurst = 1000, 2000
	fsyncPerSecond, fsyncBurst       = 20, 40
	walkPerSecond, walkBurst         = 25000, 100000
	sweepPerSecond                   = 5000
	writeBytesPerSecond              = 64 << 20
	readBytesPerSecond               = 128 << 20

	runnerWalkPerSecond       = 50000
	runnerWriteBytesPerSecond = 128 << 20
	runnerReadBytesPerSecond  = 256 << 20

	// A BULKREAD reads its files this many at a time, and a runner's mounts read at most
	// runnerBulkReads files at once together: on a loaded disk one file at a time left a cold
	// grep waiting about 100 ms a file (2026-12-17 measurement).
	bulkReadWorkers = 16
	runnerBulkReads = 32

	maxInFlight     = 256
	renameWalkCap   = 10000
	listingCap      = 100000
	treeCap         = 500000
	bulkFileCap     = 256 << 10
	bulkTotalCap    = 4 << 20
	replyChunkBytes = 1 << 20
	maxLinkTarget   = 4095

	drainEvery     = 100 * time.Millisecond
	barrierWait    = 3 * time.Second
	watchesPerCap  = 65536 // inotify watches per mount, and at most a quarter of the user's limit
	statfsBlock    = 4096  // STATFS counts in blocks of this size
	nameLimit      = 255
	changeBatchMax = 64 << 10
	changeLogItems = 100000
	changeLogBytes = 16 << 20
	sweepEvery     = 120 * time.Second
	settleW        = 100 * time.Millisecond // §6.3.3: W
	settleCoarse   = 2 * time.Second        // for a change time with no sub-second part
	coalesceDelay  = 10 * time.Millisecond
	livenessLimit  = 10 * time.Second
)

// A clock is the time source of everything that waits or stamps, so specs can drive it.
type clock struct {
	now   func() time.Time
	sleep func(ctx context.Context, d time.Duration) error
}

func realSleep(ctx context.Context, d time.Duration) error {
	if d <= 0 {
		return ctx.Err()
	}
	t := time.NewTimer(d)
	defer t.Stop()
	select {
	case <-t.C:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

// A bucket is a token bucket. take delays the caller until its tokens are there and never refuses;
// try takes them only if they are there now.
type bucket struct {
	mu     sync.Mutex
	rate   float64 // tokens a second
	burst  float64
	tokens float64
	last   time.Time
	clk    *clock
}

func newBucket(clk *clock, perSecond, burst float64) *bucket {
	return &bucket{rate: perSecond, burst: burst, tokens: burst, last: clk.now(), clk: clk}
}

func (b *bucket) refill() {
	now := b.clk.now()
	if d := now.Sub(b.last); d > 0 {
		b.tokens += d.Seconds() * b.rate
		if b.tokens > b.burst {
			b.tokens = b.burst
		}
	}
	b.last = now
}

// take draws n tokens, going into debt if it must, and waits the debt out.
func (b *bucket) take(ctx context.Context, n float64) error {
	if b == nil || n <= 0 {
		return nil
	}
	b.mu.Lock()
	b.refill()
	b.tokens -= n
	var wait time.Duration
	if b.tokens < 0 {
		wait = time.Duration(-b.tokens / b.rate * float64(time.Second))
	}
	b.mu.Unlock()
	if wait <= 0 {
		return nil
	}
	if err := b.clk.sleep(ctx, wait); err != nil {
		// The caller gave up (a CANCEL, the mount's end): hand the tokens back.
		b.mu.Lock()
		b.tokens += n
		b.mu.Unlock()
		return err
	}
	return nil
}

// debt draws n tokens without waiting and returns how long the bucket stays in debt: for work
// that must not hold its caller, which delays its next piece of work instead.
func (b *bucket) debt(n float64) time.Duration {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.refill()
	b.tokens -= n
	if b.tokens >= 0 {
		return 0
	}
	return time.Duration(-b.tokens / b.rate * float64(time.Second))
}

// refund hands back tokens a request drew for work it turned out not to do.
func (b *bucket) refund(n float64) {
	b.mu.Lock()
	if b.tokens += n; b.tokens > b.burst {
		b.tokens = b.burst
	}
	b.mu.Unlock()
}

func (b *bucket) try(n float64) bool {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.refill()
	if b.tokens < n {
		return false
	}
	b.tokens -= n
	return true
}

// RunnerLimits is what every mount of one runner process shares (§4): the byte and walk rates,
// and the inotify watches the runner's mounts may hold together.
type RunnerLimits struct {
	walks, writeBytes, readBytes *bucket
	volumes                      sync.Map      // device id to its shared free-space reading and reservations
	bulkReads                    chan struct{} // a slot per file a BULKREAD is reading

	mu           sync.Mutex
	watchesHeld  int
	watchesLimit func() int // the user's fs.inotify.max_user_watches
}

// NewRunnerLimits makes the per-runner bounds. watchLimit reads the user's inotify watch limit;
// nil reads the system's.
func NewRunnerLimits(watchLimit func() int) *RunnerLimits {
	clk := &clock{now: time.Now, sleep: realSleep}
	return newRunnerLimits(clk, watchLimit)
}

func newRunnerLimits(clk *clock, watchLimit func() int) *RunnerLimits {
	if watchLimit == nil {
		watchLimit = systemWatchLimit
	}
	return &RunnerLimits{
		walks:        newBucket(clk, runnerWalkPerSecond, walkBurst),
		writeBytes:   newBucket(clk, runnerWriteBytesPerSecond, runnerWriteBytesPerSecond),
		readBytes:    newBucket(clk, runnerReadBytesPerSecond, runnerReadBytesPerSecond),
		bulkReads:    make(chan struct{}, runnerBulkReads),
		watchesLimit: watchLimit,
	}
}

// takeWatch reserves one watch of the runner's half of the user's limit.
func (l *RunnerLimits) takeWatch(limit int) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.watchesHeld >= limit/2 {
		return false
	}
	l.watchesHeld++
	return true
}

func (l *RunnerLimits) releaseWatches(n int) {
	l.mu.Lock()
	l.watchesHeld -= n
	l.mu.Unlock()
}

// limits are one mount's buckets and counts.
type limits struct {
	clk    *clock
	runner *RunnerLimits

	ops, prefetch, fsync, walks, sweep, writeBytes, readBytes *bucket
	slots                                                     chan struct{} // the 32 requests in flight

	space func() (total, free uint64, err error)

	growthCap, entryCap int64

	mu       sync.Mutex
	growth   int64 // net bytes this mount added
	entries  int64 // net entries this mount created
	reserved int64 // outstanding for the one mutation applying on this mount
	disk     *diskSpace
}

type diskSpace struct {
	mu          sync.Mutex
	spaceAt     time.Time
	total, free uint64
	sinceStat   int64 // completed growth since the latest reading
	pending     int64 // all mounts' unfinished reservations, including across a reread
}

func newLimits(clk *clock, runner *RunnerLimits, device uint64, space func() (uint64, uint64, error)) *limits {
	disk, _ := runner.volumes.LoadOrStore(device, new(diskSpace))
	return &limits{
		disk:       disk.(*diskSpace),
		clk:        clk,
		runner:     runner,
		ops:        newBucket(clk, opsPerSecond, opsBurst),
		prefetch:   newBucket(clk, prefetchPerSecond, prefetchBurst),
		fsync:      newBucket(clk, fsyncPerSecond, fsyncBurst),
		walks:      newBucket(clk, walkPerSecond, walkBurst),
		sweep:      newBucket(clk, sweepPerSecond, sweepPerSecond/10),
		writeBytes: newBucket(clk, writeBytesPerSecond, writeBytesPerSecond),
		readBytes:  newBucket(clk, readBytesPerSecond, readBytesPerSecond),
		slots:      make(chan struct{}, maxInFlight),
		space:      space,
		growthCap:  growthCapBytes,
		entryCap:   entryCap,
	}
}

// walked charges entries visited for TREE, LISTDIR, a rescan or a rename's subtree walk.
func (l *limits) walked(ctx context.Context, entries int) error {
	if err := l.walks.take(ctx, float64(entries)); err != nil {
		return err
	}
	return l.runner.walks.take(ctx, float64(entries))
}

func (l *limits) wrote(ctx context.Context, n int) error {
	if err := l.writeBytes.take(ctx, float64(n)); err != nil {
		return err
	}
	return l.runner.writeBytes.take(ctx, float64(n))
}

func (l *limits) read(ctx context.Context, n int) error {
	if err := l.readBytes.take(ctx, float64(n)); err != nil {
		return err
	}
	return l.runner.readBytes.take(ctx, float64(n))
}

// tryRead draws read bytes only if they are there now.
func (l *limits) tryRead(n int) bool {
	if !l.readBytes.try(float64(n)) {
		return false
	}
	if !l.runner.readBytes.try(float64(n)) {
		l.readBytes.refund(float64(n))
		return false
	}
	return true
}

// readIdle draws read bytes for a prefetch: it waits until they are there and leaves no debt, so
// a read a process waits on never waits behind it (§6.7.2 step 3).
func (l *limits) readIdle(ctx context.Context, n int) error {
	for !l.tryRead(n) {
		if err := l.clk.sleep(ctx, 10*time.Millisecond); err != nil {
			return err
		}
	}
	return nil
}

// unread hands back the bytes a read was charged for and did not read.
func (l *limits) unread(n int) {
	if n > 0 {
		l.readBytes.refund(float64(n))
		l.runner.readBytes.refund(float64(n))
	}
}

func floorOf(total uint64) uint64 {
	floor := total / 100 * floorPercent
	if floor < floorMinBytes {
		floor = floorMinBytes
	}
	return floor
}

// refreshSpace reads the file system when the last reading is over a second old, or at once for a
// request that would add more than 64 MiB.
func (l *limits) refreshSpace(adding int64) {
	now := l.clk.now()
	d := l.disk
	if !d.spaceAt.IsZero() && now.Sub(d.spaceAt) < floorStatEvery && adding <= floorFreshAbove {
		return
	}
	total, free, err := l.space()
	if err != nil {
		d.free = 0 // no growth on a reading we could not verify
		return
	}
	d.total, d.free, d.spaceAt, d.sinceStat = total, free, now, 0
}

// aboveFloor is how many bytes the mount may still add before the file system reaches its floor.
func (l *limits) aboveFloor() int64 {
	d := l.disk
	room := int64(d.free) - int64(floorOf(d.total)) - d.sinceStat - d.pending
	if room < 0 {
		return 0
	}
	return room
}

// reserve takes a growing request's bytes and entries before it is applied (§6.7.2 step 9), so
// that parallel requests cannot pass a cap together: ENOSPC at the floor (E46), EDQUOT at the
// growth or entry cap (E47). A request that adds nothing is never refused.
func (l *limits) reserve(bytes, entries int64) Errno {
	if bytes <= 0 && entries <= 0 {
		return OK
	}
	bytes += entries * entryBytes
	l.mu.Lock()
	defer l.mu.Unlock()
	if entries > 0 && l.entries+entries > l.entryCap {
		return EDQUOT
	}
	if bytes > l.growthCap-l.growth {
		return EDQUOT
	}
	l.disk.mu.Lock()
	defer l.disk.mu.Unlock()
	l.refreshSpace(bytes)
	if bytes > l.aboveFloor() {
		return ENOSPC
	}
	l.growth += bytes
	l.entries += entries
	l.reserved += bytes
	l.disk.pending += bytes
	return OK
}

// release hands back what a request reserved and did not use, or what it freed.
func (l *limits) release(bytes, entries int64) {
	bytes += entries * entryBytes
	l.mu.Lock()
	l.growth -= bytes
	l.entries -= entries
	l.disk.mu.Lock()
	undo := min(l.reserved, bytes)
	l.reserved -= undo
	l.disk.pending -= undo
	l.disk.mu.Unlock()
	l.mu.Unlock()
}

func (l *limits) finishReservation() {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.disk.mu.Lock()
	l.disk.pending -= l.reserved
	l.disk.sinceStat += l.reserved
	l.reserved = 0
	l.disk.mu.Unlock()
}

// statfs is what the sandbox can still add (§6.7.5): the lesser of the space above the floor and
// what is left of the growth cap, and what is left of the entry cap.
func (l *limits) statfs() StatfsBody {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.disk.mu.Lock()
	defer l.disk.mu.Unlock()
	l.refreshSpace(0)
	free := l.aboveFloor()
	if left := l.growthCap - l.growth; left < free {
		free = left
	}
	if free < 0 {
		free = 0
	}
	files := l.entryCap - l.entries
	if files < 0 {
		files = 0
	}
	return StatfsBody{
		Blocks:  l.disk.total / statfsBlock,
		Bfree:   uint64(free) / statfsBlock,
		Files:   uint64(l.entryCap),
		Ffree:   uint64(files),
		Namelen: nameLimit,
	}
}
