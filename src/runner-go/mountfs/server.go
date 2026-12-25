package mountfs

import (
	"context"
	"crypto/hmac"
	"crypto/rand"
	"errors"
	"fmt"
	"hash/maphash"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

// The file server of one mount (plan §6.7): the handshake and the streams (§6.5), the pipeline
// every request runs through (§6.7.2), and the loop behind the change stream (§6.3.8).

// Why a mount ended (contract §6.14).
const (
	EndUnmount    = 1
	EndLost       = 2
	EndProtocol   = 3
	EndRunnerGone = 4
)

const (
	// ReattachLimit is L (§6.5): how long a mount waits for its stream to come back.
	ReattachLimit = 60 * time.Second

	openTimeoutMs = 1000    // t_k: how long gVisor may serve an entry the daemon gave it
	openMaxWrite  = 1 << 20 // max_write (§6.3.6)

	// outHighWater is how much of the control lane may be queued for the stream before those who
	// fill it wait. Only READ and BULKREAD replies use the data lane, which the daemon's own
	// reservations bound (§6.3.7); they neither count here nor hold a PONG back.
	outHighWater = 4 << 20
	gateEvery    = 200 * time.Millisecond
	skewNoteOver = 2 * time.Second
)

// BarrierNote is added to a command's result when the mount did not confirm the latest changes in
// time (§6.3.8).
const BarrierNote = "The mount did not confirm the latest changes within 3 s; this command may see files up to 2 s old."

var (
	// ErrBadProof is a reattach the daemon failed to prove itself on (§6.5); the third ends the mount.
	ErrBadProof = errors.New("the sandbox did not prove it holds this mount's secret")
	// ErrEnded is an operation on a mount that has ended.
	ErrEnded    = errors.New("the mount has ended")
	errDetached = errors.New("the mount's stream is down")
)

// A Link carries one stream of a mount: kind-4 payloads, one fragment each (contract §1).
type Link interface {
	ReadFragment() ([]byte, error)
	WriteFragment(p []byte) error
	Close() error
}

// Config is what a mount is made of.
type Config struct {
	Root     string   // the session's worktree
	MountID  [16]byte // 128 random bits from the mount client (§6.5)
	K        [32]byte // the per-mount secret; it travels in OPEN and nowhere else
	ReadOnly bool
	Excludes []string // gitignore patterns without negation (§6.2.3)
	Locals   []string // local directories, relative to the root (§6.2.3)
	RunnerID string   // with the root's path, the local key
	// Refuses reports whether the session's mode refuses writes now (§6.7.4). It is read at each
	// mutating request; nil never refuses.
	Refuses func() bool
	// BeforeServe runs once, after the first handshake and before requests are admitted.
	BeforeServe func() error
	// GitEnv is the session's environment for `git config` (§6.7.7); nil is the runner's own.
	GitEnv []string
	// RefreshGitEnv supplies the replacement environment when a reclaimed session adopts a claim.
	// The server calls it under the mutation lock before consulting the computed denied paths.
	RefreshGitEnv func() (env []string, changed bool)
	// Runner holds the bounds every mount of this runner process shares (§4).
	Runner *RunnerLimits
	Logf   func(format string, args ...any)
	// Space reads the size and the free bytes of the worktree's file system for the free-space floor
	// (§4). nil, which is every production mount, reads the worktree's own file system; tests set it
	// so a mount does not depend on the free space of the host they run on.
	Space func() (total, free uint64, err error)

	now   func() time.Time
	sleep func(ctx context.Context, d time.Duration) error
	tune  tuning
}

// tuning holds the bounds a spec has to reach without building half a million files.
type tuning struct {
	listingCap, treeCap, renameWalkCap int
	watchCap                           int // 0: the lesser of 65,536 and a quarter of the user's limit
	inline                             int // entries of new subtrees one drain sends before the rest waits
	sweepEvery, liveness, handshake    time.Duration
	barrierWait                        time.Duration
	endLinger                          time.Duration     // how long an ended mount waits for the daemon to close its stream
	bulkRead                           func(name string) // called before a BULKREAD reads a file: tests hold reads back
}

func (t tuning) withDefaults() tuning {
	def := func(v *int, d int) {
		if *v == 0 {
			*v = d
		}
	}
	dur := func(v *time.Duration, d time.Duration) {
		if *v == 0 {
			*v = d
		}
	}
	def(&t.listingCap, listingCap)
	def(&t.treeCap, treeCap)
	def(&t.renameWalkCap, renameWalkCap)
	def(&t.inline, 2000)
	dur(&t.sweepEvery, sweepEvery)
	dur(&t.liveness, livenessLimit)
	dur(&t.handshake, livenessLimit)
	dur(&t.barrierWait, barrierWait)
	dur(&t.endLinger, 2*time.Second)
	return t
}

// A stream is one WebSocket's worth of a mount: the first, or one made by a reattach.
type stream struct {
	link   Link
	epoch  uint64
	ctx    context.Context
	cancel context.CancelFunc
	lost   chan struct{}
}

type ping struct {
	clock int64
	epoch uint64
	at    time.Time // when it arrived, for the PONG's lag (stats.go)
}

// A flight is a non-mutating request in progress, for CANCEL (§6.4.4).
type flight struct {
	cancel  context.CancelFunc
	started atomic.Bool
}

// A mutJob is one mutating request queued for the ordered mutation worker so pipelined write-behind
// operations (e.g. CREATE followed by WRITE) always apply in strict arrival order.
type mutJob struct {
	ctx     context.Context
	cancel  context.CancelFunc
	m       *Message
	arrived time.Time
	release func()
}

// A Server serves one mount of one worktree.
type Server struct {
	mkdirGen    atomic.Bool // the daemon named FeatureMkdirGeneration (PeerFeatures)
	writeBehind atomic.Bool // the daemon named FeatureWriteBehind (PeerFeatures) on a rw mount
	sendClock   atomic.Bool // the daemon named FeatureSendClock (PeerFeatures)
	clockBase   time.Time   // the origin of the send clock

	cfg     Config
	clk     *clock
	root    *root
	pol     *policy
	git     *gitConfig
	gitView *gitView
	lim     *limits
	tune    tuning
	ids     *idTable
	w       *watcher
	seed    maphash.Seed
	locals  []Path

	ctx      context.Context // the mount's life
	cancel   context.CancelFunc
	done     chan struct{}
	closed   chan struct{}
	loopDone chan struct{}
	endOnce  sync.Once
	wg       sync.WaitGroup // requests in progress

	ready, resume, kickCh chan struct{}

	mutateMu sync.Mutex // the namespace and growth checks belong to the mutation they authorize
	mutMu    sync.Mutex // protects mutQ for strict FIFO mutation execution
	mutCond  *sync.Cond
	mutQ     []mutJob
	mutDone  chan struct{}
	intakeMu sync.Mutex   // finish admitting an old frame before installing its replacement stream
	viewMu   sync.RWMutex // see changes.go: held from looking at an object until its message is queued
	// viewWaiting counts requests waiting for viewMu's read side; the change loop's exclusive holds
	// let them in between two paths (yieldView) rather than at the end of a chunk.
	viewWaiting atomic.Int32
	// A waiting dirty refresh interrupts optional walks at their next entry boundary.
	refreshWaiting atomic.Int32
	listMu         sync.Mutex // one listing is put together at a time

	walkAt        time.Time // the change loop's own: when its walk debt is paid
	walkReads     map[string]*walkRead
	testWalkEntry func()

	mu      sync.Mutex
	outCond *sync.Cond

	cur       *stream
	lossWhy   string // why the last stream was lost, for whoever reports a lost mount
	accepted  uint64 // the last attach epoch accepted
	badProofs int
	ended     bool
	endReason uint8
	endText   string
	offset    time.Duration // the sandbox's clock minus the runner's (§6.7.8)

	// Two lanes onto the one ordered stream. The writer takes the control lane first, at message
	// boundaries: CHANGE, TRUST, MODE, PONG, BARRIER, END and every reply but READ's and
	// BULKREAD's keep their order among themselves, so a PONG still follows the CHANGEs of its
	// drain. A data reply may be overtaken by them: the daemon drops a READ or BULKREAD answer
	// whose file changed after it was asked for (its revision), so reading it later than a newer
	// message is the same as the runner having read it later.
	out       [][]byte
	outAt     []time.Time // when each of out was queued (stats.go)
	data      [][]byte    // the data lane
	dataAt    []time.Time
	outBytes  int // both lanes
	dataBytes int // the data lane's share of outBytes
	stats     serverStats

	pings        []ping
	pingsWaiting int
	barriers     map[uint64]chan struct{}
	barrierAsk   []uint64
	barrierNext  uint64
	drains       map[uint64]chan struct{}
	drainNext    uint64
	refusals     []RefusedChange
	refusedIDs   map[uint64]bool
	flying       map[uint64]*flight
	treeAsked    bool
	treeEpoch    uint64
	treeID       uint64
	treeDone     bool
	treeCh       chan struct{}
	modeSent     bool

	dirs        map[string]*dirState
	wds         map[int32]string
	untrusted   map[string]int // for the mount's life; the value is how many directories it stands for
	pending     map[string]bool
	expandQ     []string
	tracked     int
	watches     int
	watchCap    int
	watchLimit  int
	unwatched   int
	seq         uint64
	log         []logEntry
	logBytes    int
	logItems    int
	dirty       map[string]int
	wantRescan  bool
	scan        *scan
	settleDue   map[string]int64
	settleQ     []settleItem
	settleSlowQ []settleItem
}

// New makes §6.7.6's checks of the worktree, opens its root, reads git's configuration and starts
// the watcher. The mount exists once Open has brought its first stream up.
func New(cfg Config) (*Server, error) {
	if err := Supported(); err != nil {
		return nil, err
	}
	clk := &clock{now: cfg.now, sleep: cfg.sleep}
	if clk.now == nil {
		clk.now = time.Now
	}
	if clk.sleep == nil {
		clk.sleep = realSleep
	}
	if cfg.Runner == nil {
		cfg.Runner = NewRunnerLimits(nil)
	}
	if cfg.Logf == nil {
		cfg.Logf = func(string, ...any) {}
	}
	excludes, err := parseExcludes(cfg.Excludes)
	if err != nil {
		return nil, err
	}
	r, err := openRoot(cfg.Root, clk.now)
	if err != nil {
		return nil, err
	}
	locals, err := parseLocals(cfg.Locals, pathLen(r.final), r.maxFullPath())
	if err != nil {
		r.close()
		return nil, err
	}
	pol := newPolicy(excludes, locals)
	git := newGitConfig(r.final, cfg.GitEnv)
	if _, err := git.current(); err != nil {
		r.close()
		return nil, fmt.Errorf("The worktree's git configuration could not be read: %v.", err)
	}
	gv := openGitView(r, pol, clk.now)
	w, err := newWatcher()
	if err != nil {
		gv.close()
		r.close()
		return nil, fmt.Errorf("The worktree's watcher could not be started: %v.", err)
	}
	space := cfg.Space
	if space == nil {
		space = r.fsSpace
	}
	ctx, cancel := context.WithCancel(context.Background())
	s := &Server{
		cfg: cfg, clk: clk, root: r, git: git, gitView: gv, w: w, clockBase: time.Now(),
		pol:    pol,
		lim:    newLimits(clk, cfg.Runner, r.dev, space),
		tune:   cfg.tune.withDefaults(),
		ids:    newIDTable(),
		seed:   maphash.MakeSeed(),
		locals: locals,
		ctx:    ctx, cancel: cancel,
		done: make(chan struct{}), closed: make(chan struct{}), loopDone: make(chan struct{}), mutDone: make(chan struct{}),
		ready: make(chan struct{}), resume: make(chan struct{}), kickCh: make(chan struct{}, 1),
		barriers: map[uint64]chan struct{}{}, drains: map[uint64]chan struct{}{}, refusedIDs: map[uint64]bool{},
		flying: map[uint64]*flight{}, treeCh: make(chan struct{}),
		dirs: map[string]*dirState{}, wds: map[int32]string{}, untrusted: map[string]int{},
		pending: map[string]bool{}, dirty: map[string]int{}, settleDue: map[string]int64{},
	}
	if gv != nil {
		// The virtual `.git` view is served live from the runner without burning inotify watches
		// or counting against Unwatched (0 directories added to s.unwatched).
		s.untrusted[".git"] = 0
	}
	s.outCond = sync.NewCond(&s.mu)
	s.mutCond = sync.NewCond(&s.mutMu)
	s.stats.started = time.Now()
	// §4: a mount takes at most 65,536 watches and at most a quarter of the user's limit, read at
	// mount; the runner's mounts together take at most half (RunnerLimits).
	s.watchLimit = cfg.Runner.watchesLimit()
	s.watchCap = s.tune.watchCap
	if s.watchCap == 0 {
		s.watchCap = min(watchesPerCap, s.watchLimit/4)
	}
	go s.mutWorker()
	go s.loop()
	go s.pollWatcher()
	return s, nil
}

func (s *Server) logf(format string, args ...any) { s.cfg.Logf(format, args...) }

func (s *Server) refuses() bool {
	return s.cfg.ReadOnly || (s.cfg.Refuses != nil && s.cfg.Refuses())
}

// newGitConfig reads the worktree's effective git configuration by git itself (§6.7.7).
func newGitConfig(root string, env []string) *gitConfig {
	if env == nil {
		env = os.Environ()
	}
	run := func(args ...string) ([]byte, error) {
		cmd := exec.Command("git", append([]string{"-C", root}, args...)...)
		cmd.Env = env
		return cmd.Output()
	}
	g := &gitConfig{root: root, now: time.Now, list: func() ([]byte, error) { return run("config", "--list", "--show-origin", "-z") }}
	for _, kv := range env {
		key, value, _ := strings.Cut(kv, "=")
		switch key {
		case "HOME":
			g.home = value
		case "XDG_CONFIG_HOME":
			g.configFiles = append(g.configFiles, filepath.Join(value, "git", "config"))
		case "GIT_CONFIG_SYSTEM", "GIT_CONFIG_GLOBAL":
			g.configFiles = append(g.configFiles, value)
		}
	}
	if g.home == "" {
		g.home, _ = os.UserHomeDir()
	}
	// The HEAD an includeIf "onbranch:" depends on; a root that is no checkout has none.
	if out, err := run("rev-parse", "--absolute-git-dir"); err == nil {
		g.head = filepath.Join(strings.TrimSpace(string(out)), "HEAD")
		if common, err := run("rev-parse", "--git-common-dir"); err == nil {
			g.configFiles = append(g.configFiles, filepath.Join(g.abs(strings.TrimSpace(string(common)), root), "config"))
		}
	}
	return g
}

// ---- the mount's life ----

// FeatureMkdirGeneration is the daemon's word that it reads a MKDIR or SYMLINK reply carrying the new
// object's generation after its attributes, and so asks no LOOKUP for its id (contract v1, amendment
// 2026-12-10). A daemon from before it announces nothing and gets attributes only.
const FeatureMkdirGeneration = "mkdir-generation"

// PeerFeatures takes the additions to contract v1 the daemon announced in its `mounted` control
// message, or a reattach's `attached`. They only add: what a mount learned holds for its life.
func (s *Server) PeerFeatures(features []string) {
	for _, f := range features {
		switch f {
		case FeatureMkdirGeneration:
			s.mkdirGen.Store(true)
		case FeatureSendClock:
			s.sendClock.Store(true)
		case FeatureWriteBehind:
			if !s.cfg.ReadOnly {
				s.enableWriteBehind()
			}
		}
	}
}

// Done is closed when the mount has ended.
func (s *Server) Done() <-chan struct{} { return s.done }

// Ended says why the mount ended (contract §6.14), once Done is closed.
func (s *Server) Ended() (reason uint8, text string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.endReason, s.endText
}

// Close ends the mount as an unmount and waits until nothing of it runs.
func (s *Server) Close() {
	s.end(EndUnmount, "The mount was unmounted.", true)
	<-s.closed
}

// end ends the mount once. tell sends END on the stream, where one is up.
func (s *Server) end(reason uint8, text string, tell bool) {
	s.endOnce.Do(func() {
		s.mu.Lock()
		s.ended, s.endReason, s.endText = true, reason, text
		st := s.cur
		if st != nil && tell {
			if wire, err := EncodeMessage(&Message{Type: MsgTypeEnd, Body: &EndBody{Reason: reason, Text: text}}); err == nil {
				s.enqueueLocked(wire)
			}
		}
		s.mu.Unlock()
		close(s.done)
		s.cancel()
		s.outCond.Broadcast()
		// Pair the shutdown wakeup with the worker's context check before Wait.
		s.mutMu.Lock()
		s.mutCond.Broadcast()
		s.mutMu.Unlock()
		go func() {
			if st != nil {
				// The reader detaches once the daemon closes the stream; a stream that takes nothing, or a
				// daemon that never closes it, ends anyway.
				select {
				case <-st.lost:
				case <-time.After(s.tune.endLinger):
					s.detach(st)
				}
			}
			<-s.loopDone
			<-s.mutDone
			s.wg.Wait()
			s.logStats()
			s.mu.Lock()
			held := s.watches
			s.watches = 0
			s.mu.Unlock()
			s.cfg.Runner.releaseWatches(held)
			s.w.close()
			s.gitView.close()
			s.root.close()
			close(s.closed)
		}()
	})
}

func (s *Server) protocolError(err error) {
	s.logf("mount: %v", err)
	text := "The mount ended on a protocol error."
	var pe *ProtocolError
	if errors.As(err, &pe) {
		text = "The mount ended on a protocol error: " + pe.Code + "."
	}
	s.end(EndProtocol, text, true)
}

// ---- the streams (§6.5) ----

func writeMessage(link Link, m *Message) error {
	wire, err := EncodeMessage(m)
	if err != nil {
		return err
	}
	for _, f := range SplitMessage(wire) {
		if err := link.WriteFragment(f); err != nil {
			return err
		}
	}
	return nil
}

// readWire reads one whole message's fragments.
func readWire(link Link) ([]byte, error) {
	var wire []byte
	for {
		f, err := link.ReadFragment()
		if err != nil {
			return nil, err
		}
		if len(f) < 2 || len(f) > MaxFragmentData+1 || f[0]&^fragmentFlagMore != 0 || len(wire)+len(f)-1 > MaxMessage {
			return nil, newProtocolError(ProtoMalformed, "an invalid mount fragment")
		}
		wire = append(wire, f[1:]...)
		if f[0] == 0 {
			return wire, nil
		}
	}
}

// readHandshake reads the one message a handshake waits for, and gives up after a while.
func (s *Server) readHandshake(link Link) (*Message, error) {
	t := time.AfterFunc(s.tune.handshake, func() { link.Close() })
	defer t.Stop()
	wire, err := readWire(link)
	if err != nil {
		return nil, err
	}
	return DecodeMessage(wire)
}

// Open brings the mount up on its first stream: OPEN, then the daemon's READY, with NTP's four
// timestamps for the clock offset (§6.7.8). The channel it returns is closed when the stream is
// lost; the mount then waits for Attach.
func (s *Server) Open(link Link) (lost <-chan struct{}, err error) {
	mode := uint8(1)
	if s.cfg.ReadOnly {
		mode = 2
	}
	t1 := s.clk.now()
	open := &OpenBody{
		K: s.cfg.K, Mode: mode, Tk: openTimeoutMs, L: uint32(ReattachLimit / time.Second), MaxWrite: openMaxWrite,
		T1: t1.UnixNano(), LocalKey: LocalKey(s.cfg.RunnerID, s.root.final), Excludes: s.cfg.Excludes, Locals: s.locals,
	}
	if err := writeMessage(link, &Message{Type: MsgTypeOpen, Body: open}); err != nil {
		return nil, err
	}
	m, err := s.readHandshake(link)
	if err != nil {
		return nil, err
	}
	ready, ok := m.Body.(*ReadyBody)
	if m.Type != MsgTypeReady || !ok {
		return nil, newProtocolError(ProtoMalformed, "a message of type %d where READY was due", m.Type)
	}
	t4 := s.clk.now()
	offset := (time.Duration(ready.T2-t1.UnixNano()) + time.Duration(ready.T3-t4.UnixNano())) / 2
	s.mu.Lock()
	s.offset = offset
	s.mu.Unlock()
	return s.attach(link, 1, 0, false)
}

// Attach brings the mount back on a new stream (§6.5): HELLO, the daemon's PROVE, then ACCEPT or
// REFUSE. A refused proof returns ErrBadProof; the third ends the mount.
func (s *Server) Attach(link Link) (lost <-chan struct{}, err error) {
	s.mu.Lock()
	if s.ended {
		s.mu.Unlock()
		return nil, ErrEnded
	}
	epoch := max(s.accepted, 1) + 1 // OPEN owns epoch 1, even when its READY was lost.
	s.mu.Unlock()
	var nr [32]byte
	if _, err := rand.Read(nr[:]); err != nil {
		return nil, err
	}
	hello := &HelloBody{MountID: s.cfg.MountID, Nr: nr, Clock: s.clk.now().UnixNano()}
	if err := writeMessage(link, &Message{Type: MsgTypeHello, ID: epoch, Body: hello}); err != nil {
		return nil, err
	}
	m, err := s.readHandshake(link)
	if err != nil {
		return nil, err
	}
	prove, ok := m.Body.(*ProveBody)
	proven := false
	if ok && m.Type == MsgTypeProve && m.ID == epoch {
		want := MACDaemonProof(s.cfg.K[:], s.cfg.MountID[:], epoch, nr[:], prove.Nd[:])
		proven = hmac.Equal(want[:], prove.Macd[:])
	}
	if !proven {
		_ = writeMessage(link, &Message{Type: MsgTypeRefuse, ID: epoch, Body: &RefuseBody{Reason: 1}})
		link.Close()
		s.mu.Lock()
		s.badProofs++
		bad := s.badProofs
		s.mu.Unlock()
		if bad >= 3 {
			s.end(EndLost, "The mount ended: the sandbox failed to prove itself 3 times.", false)
		}
		return nil, ErrBadProof
	}
	s.ids.noteFloor(m.Floor)
	macr := MACRunnerProof(s.cfg.K[:], s.cfg.MountID[:], epoch, nr[:], prove.Nd[:])
	accept := &AcceptBody{Macr: macr, HighestIDSeen: s.ids.highestSeen()}
	if err := writeMessage(link, &Message{Type: MsgTypeAccept, ID: epoch, Body: accept}); err != nil {
		return nil, err
	}
	return s.attach(link, epoch, m.Seq, true)
}

// attach makes a stream the mount's own. After a reattach it sends again the changes the daemon
// has not applied, under their own numbers, and then MODE.
func (s *Server) attach(link Link, epoch, daemonSeq uint64, again bool) (<-chan struct{}, error) {
	s.mu.Lock()
	old := s.cur
	s.mu.Unlock()
	if old != nil {
		s.detach(old)
	}
	s.intakeMu.Lock()
	defer s.intakeMu.Unlock()
	s.mu.Lock()
	if s.ended {
		s.mu.Unlock()
		link.Close()
		return nil, ErrEnded
	}
	if s.accepted == 0 && s.cfg.BeforeServe != nil {
		if err := s.cfg.BeforeServe(); err != nil {
			s.mu.Unlock()
			link.Close()
			return nil, err
		}
	}
	ctx, cancel := context.WithCancel(s.ctx)
	st := &stream{link: link, epoch: epoch, ctx: ctx, cancel: cancel, lost: make(chan struct{})}
	s.cur, s.accepted, s.badProofs = st, epoch, 0
	s.out, s.outAt, s.outBytes, s.pings, s.pingsWaiting = nil, nil, 0, nil, 0
	s.data, s.dataAt, s.dataBytes = nil, nil, 0
	s.stats.queued(0, time.Now())
	if again && daemonSeq < s.seq {
		if len(s.log) == 0 || s.log[0].seq > daemonSeq+1 {
			// The gap makes the daemon discard its tree. Republish the watched
			// entries and every outstanding trust exception (§10.9).
			s.emitTrustLocked(nil, false)
			for key := range s.untrusted {
				if key != "" {
					s.emitTrustLocked(splitKey(key), false)
				}
			}
			for key := range s.pending {
				s.emitTrustLocked(splitKey(key), false)
			}
			s.scan = &scan{queue: []string{""}, rescan: true, full: true}
		} else {
			for _, e := range s.log {
				if e.seq > daemonSeq {
					s.enqueueLocked(e.wire)
				}
			}
		}
	}
	s.modeSent = s.refuses()
	if wire, err := EncodeMessage(&Message{Type: MsgTypeMode, Body: &ModeBody{Refused: s.modeSent}}); err == nil {
		s.enqueueLocked(wire)
	}
	if s.writeBehind.Load() {
		if wire, err := EncodeMessage(&Message{Type: MsgTypeDrain, ID: 0, Seq: batchLevel, Body: &struct{}{}}); err == nil {
			s.enqueueLocked(wire)
		}
		var drainIDs []uint64
		for id := range s.drains {
			drainIDs = append(drainIDs, id)
		}
		slices.Sort(drainIDs)
		for _, id := range drainIDs {
			if wire, err := EncodeMessage(&Message{Type: MsgTypeDrain, ID: id, Body: &struct{}{}}); err == nil {
				s.enqueueLocked(wire)
			}
		}
	}
	s.mu.Unlock()
	go s.writer(st)
	go s.reader(st)
	s.kick()
	return st.lost, nil
}

// detach takes a stream down. What was queued for it is dropped: a mutating request's reply is in
// the id table, a change is in the log or still to be read, and the rest the daemon asks again.
func (s *Server) detach(st *stream) {
	s.mu.Lock()
	if s.cur != st {
		s.mu.Unlock()
		return
	}
	s.cur, s.out, s.outAt, s.outBytes, s.pings, s.pingsWaiting = nil, nil, nil, 0, nil, 0
	s.data, s.dataAt, s.dataBytes = nil, nil, 0
	s.mu.Unlock()
	s.stats.queued(0, time.Now())
	st.cancel()
	st.link.Close()
	s.outCond.Broadcast()
	close(st.lost)
	s.kick()
}

func (s *Server) kick() {
	select {
	case s.kickCh <- struct{}{}:
	default:
	}
}

// enqueueLocked queues one message on the control lane; with no stream up it is dropped.
func (s *Server) enqueueLocked(wire []byte) {
	if s.cur == nil {
		return
	}
	now := time.Now()
	s.out = append(s.out, wire)
	s.outAt = append(s.outAt, now)
	s.outBytes += len(wire)
	s.stats.queued(s.outBytes, now)
	s.outCond.Broadcast()
}

// enqueueDataLocked queues a READ or BULKREAD reply on the data lane.
func (s *Server) enqueueDataLocked(wire []byte) {
	if s.cur == nil {
		return
	}
	now := time.Now()
	s.data = append(s.data, wire)
	s.dataAt = append(s.dataAt, now)
	s.outBytes += len(wire)
	s.dataBytes += len(wire)
	s.stats.queued(s.outBytes, now)
	s.outCond.Broadcast()
}

// controlRoomLocked says whether the control lane is under its high-water mark.
func (s *Server) controlRoomLocked() bool { return s.outBytes-s.dataBytes < outHighWater }

// send queues a message for the stream of one epoch, and drops it if that stream is gone.
func (s *Server) send(epoch uint64, wire []byte) {
	s.mu.Lock()
	if s.cur != nil && s.cur.epoch == epoch {
		s.enqueueLocked(wire)
	}
	s.mu.Unlock()
}

func (s *Server) encodeReply(req *Message, body *ReplyBody, more bool) []byte {
	if (req.Op == OpMkdir || req.Op == OpSymlink) && body.Gen != nil && !s.mkdirGen.Load() {
		b := *body // a daemon that has not named FeatureMkdirGeneration reads attributes only
		b.Gen = nil
		body = &b
	}
	m := &Message{Type: MsgTypeReply, Op: req.Op, ID: req.ID, Body: body}
	if more {
		m.Flags = FlagMore
	}
	wire, err := EncodeMessage(m)
	if err != nil {
		s.logf("mount: a reply to op %d could not be encoded: %v", req.Op, err)
		wire, _ = EncodeMessage(&Message{Type: MsgTypeReply, Op: req.Op, ID: req.ID, Body: fail(EIO)})
	}
	return wire
}

func (s *Server) reply(epoch uint64, req *Message, body *ReplyBody, more bool) {
	wire := s.encodeReply(req, body, more)
	if (req.Op == OpListdir || req.Op == OpTree) && s.lim.read(s.ctx, len(wire)) != nil {
		return
	}
	if req.Op != OpRead && req.Op != OpBulkread {
		s.send(epoch, wire)
		return
	}
	s.mu.Lock()
	if s.cur != nil && s.cur.epoch == epoch {
		s.enqueueDataLocked(wire)
	}
	s.mu.Unlock()
}

// waitRoom holds a listing back while the control lane has over 4 MiB queued.
func (s *Server) waitRoom(ctx context.Context, epoch uint64) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	for {
		if s.cur == nil || s.cur.epoch != epoch || ctx.Err() != nil {
			return errDetached
		}
		if s.controlRoomLocked() {
			return nil
		}
		s.outCond.Wait()
	}
}

func (s *Server) writer(st *stream) {
	for {
		s.mu.Lock()
		for s.cur == st && len(s.out) == 0 && len(s.data) == 0 && !s.ended {
			s.outCond.Wait()
		}
		if s.cur != st {
			s.mu.Unlock()
			return
		}
		if len(s.out) == 0 && (len(s.data) == 0 || s.ended) { // ended, and END is written; data is dropped
			s.mu.Unlock()
			// The writer leaves the stream up. Closing a link at once can lose what was just written
			// to it, our END included: a relay cut drops what its far side has not read, and TCP
			// resets a socket closed with input unread. The reader detaches when the daemon closes
			// the stream, taking what the relay sends after an END of the daemon's (such as the list
			// of changes a write-behind daemon had not applied); end() does after 2 s.
			return
		}
		var wire []byte
		var at time.Time
		crossed := false
		if len(s.out) > 0 {
			wire, at = s.out[0], s.outAt[0]
			s.out[0] = nil
			s.out, s.outAt = s.out[1:], s.outAt[1:]
			before := s.outBytes - s.dataBytes
			s.outBytes -= len(wire)
			crossed = before >= outHighWater && before-len(wire) < outHighWater
		} else {
			wire, at = s.data[0], s.dataAt[0]
			s.data[0] = nil
			s.data, s.dataAt = s.data[1:], s.dataAt[1:]
			s.outBytes -= len(wire)
			s.dataBytes -= len(wire)
		}
		now := time.Now()
		s.stats.queued(s.outBytes, now)
		s.mu.Unlock()
		s.stats.sent(wire, now.Sub(at))
		if crossed {
			s.outCond.Broadcast()
			s.kick()
		}
		frags := SplitMessage(wire)
		if s.sendClock.Load() {
			// What the daemon times the link by: the moment this message's bytes begin to go.
			stampSent(frags[0], int64(time.Since(s.clockBase)))
		}
		for _, f := range frags {
			if err := st.link.WriteFragment(f); err != nil {
				s.detach(st)
				return
			}
		}
	}
}

// reader takes the daemon's messages off one stream, in order. A stream that brings nothing for
// 10 s is taken as lost (§6.5).
func (s *Server) reader(st *stream) {
	live := time.AfterFunc(s.tune.liveness, func() {
		s.logf("[mount] %x: nothing from the daemon for %s; the stream is taken as lost", s.cfg.MountID, s.tune.liveness)
		s.lost(st, fmt.Sprintf("nothing came from the sandbox for %s", s.tune.liveness))
		s.detach(st)
	})
	defer live.Stop()
	for {
		wire, err := readWire(st.link)
		if err == nil {
			live.Reset(s.tune.liveness)
			s.intakeMu.Lock()
			if st.ctx.Err() != nil {
				// The mount has ended, or this stream was replaced: answer nothing more, but read on
				// until the link ends, so the daemon's close is what takes the stream down.
				s.intakeMu.Unlock()
				continue
			}
			var m *Message
			if m, err = DecodeMessage(wire); err == nil {
				err = s.dispatch(st, m, wire)
			}
			s.intakeMu.Unlock()
		}
		var pe *ProtocolError
		switch {
		case err == nil:
		case errors.As(err, &pe):
			if st.ctx.Err() == nil {
				s.protocolError(err) // the reader reads on, so END goes out before the stream is closed
			}
		default:
			s.lost(st, "the link to the sandbox closed ("+err.Error()+")")
			s.detach(st)
			return
		}
	}
}

// lost records why the stream st went, unless st was already replaced: a detached stream says nothing more.
func (s *Server) lost(st *stream, why string) {
	s.mu.Lock()
	if s.cur == st {
		s.lossWhy = why
	}
	s.mu.Unlock()
}

// LossReason says why the mount's last stream was lost, or "" if none was.
func (s *Server) LossReason() string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.lossWhy
}

func mutating(m *Message) bool {
	switch m.Op {
	case OpWrite, OpCreate, OpMkdir, OpSymlink, OpUnlink, OpRmdir, OpRename, OpSetattr, OpBulkwrite, OpBulkunlink:
		return true
	case OpOpen:
		return m.Body.(*RequestBody).OpenTruncate
	}
	return false
}

// checkNames is the rest of §3.3's lexical rules, which the decoder leaves: every component and
// name is valid UTF-8, and a name the daemon sends is a component like any other (E35).
func checkNames(m *Message) error {
	b := m.Body.(*RequestBody)
	bad := func(names ...string) error {
		for _, n := range names {
			if !validName(n) {
				return newProtocolError(ProtoMalformedPath, "a component %q", n)
			}
		}
		return nil
	}
	for _, p := range []Path{b.Path, b.Parent, b.ToParent} {
		if err := bad(p...); err != nil {
			return err
		}
	}
	switch m.Op {
	case OpLookup, OpCreate, OpMkdir, OpSymlink, OpUnlink, OpRmdir:
		return bad(b.Name)
	case OpRename:
		return bad(b.Name, b.ToName)
	case OpBulkread:
		for _, n := range b.Names {
			if err := bad(n.Name); err != nil {
				return err
			}
		}
	case OpBulkwrite:
		for _, p := range b.Puts {
			if err := bad(p.Name); err != nil {
				return err
			}
		}
	case OpBulkunlink:
		for _, u := range b.Unlinks {
			if err := bad(u.Name); err != nil {
				return err
			}
		}
	}
	return nil
}

// dispatch handles one message from the daemon. An error it returns is a protocol error.
func (s *Server) dispatch(st *stream, m *Message, wire []byte) error {
	switch m.Type {
	case MsgTypeRequest:
		return s.request(st, m, wire)
	case MsgTypeCancel:
		s.ids.noteFloor(m.Floor)
		s.ids.cancelRequest(m.ID)
		s.mu.Lock()
		if f := s.flying[m.ID]; f != nil && !f.started.Load() {
			f.cancel()
		}
		s.mu.Unlock()
		s.outCond.Broadcast()
	case MsgTypePing:
		s.ids.noteFloor(m.Floor)
		s.mu.Lock()
		s.pings = append(s.pings, ping{m.Body.(*PingBody).Clock, st.epoch, time.Now()})
		s.pingsWaiting++
		waiting := s.pingsWaiting
		s.mu.Unlock()
		if err := CheckPingsWaiting(waiting); err != nil {
			return err
		}
		s.kick()
	case MsgTypeBarrier:
		s.mu.Lock()
		if ch := s.barriers[m.ID]; ch != nil {
			delete(s.barriers, m.ID)
			close(ch)
		}
		s.mu.Unlock()
	case MsgTypeDrain:
		s.ids.noteFloor(m.Floor)
		s.mu.Lock()
		if ch := s.drains[m.ID]; ch != nil {
			delete(s.drains, m.ID)
			close(ch)
		}
		s.mu.Unlock()
	case MsgTypeEnd:
		end := m.Body.(*EndBody)
		s.end(end.Reason, end.Text, false)
	default:
		return newProtocolError(ProtoMalformed, "a message of type %d, which only the runner sends", m.Type)
	}
	return nil
}

// request is §6.7.2's steps 1 and 2 and the bound on requests in progress (§6.4.3): at 32 the
// reader takes no further frame.
func (s *Server) request(st *stream, m *Message, wire []byte) error {
	arrived := time.Now()
	s.ids.noteFloor(m.Floor)
	if err := checkNames(m); err != nil {
		return err
	}
	if bulkOp(m.Op) && !s.writeBehind.Load() {
		// A batch is the write-behind journal's (W4): the runner never said it takes one here.
		return newProtocolError(ProtoUnknownOp, "a batch of op %d on a mount without write-behind", m.Op)
	}
	select {
	case s.lim.slots <- struct{}{}:
	case <-st.ctx.Done():
		return nil
	}
	release := func() { <-s.lim.slots }
	if mutating(m) {
		ctx, cancel := context.WithCancel(s.ctx)
		isNew, stored, err := s.ids.admit(m.ID, requestDigest(wire), st.epoch, cancel)
		if err != nil || !isNew {
			cancel()
			release()
			if stored != nil {
				s.send(st.epoch, stored) // a duplicate: answered from the table, never applied again
			}
			return err
		}
		if !s.begin() {
			cancel()
			release()
			return nil
		}
		s.mutMu.Lock()
		s.mutQ = append(s.mutQ, mutJob{ctx: ctx, cancel: cancel, m: m, arrived: arrived, release: release})
		s.mutCond.Signal()
		s.mutMu.Unlock()
		return nil
	}
	s.mu.Lock()
	if m.Op == OpTree {
		// One TREE per mount (§4). The daemon may ask it again under the same id after a
		// reattach, as it asks any unanswered request again.
		second := s.treeAsked && (s.treeID != m.ID || s.treeEpoch == st.epoch)
		if err := CheckTreeAllowed(second, m.Body.(*RequestBody).Path); err != nil {
			s.mu.Unlock()
			release()
			return err
		}
		s.treeAsked, s.treeID, s.treeEpoch = true, m.ID, st.epoch
	}
	ctx, cancel := context.WithCancel(st.ctx)
	f := &flight{cancel: cancel}
	s.flying[m.ID] = f
	s.mu.Unlock()
	s.ids.noteSeen(m.ID)
	if !s.begin() {
		cancel()
		release()
		return nil
	}
	go func() {
		defer s.wg.Done()
		defer release()
		defer cancel()
		s.runPlain(ctx, st, f, m, arrived)
		s.mu.Lock()
		if s.flying[m.ID] == f {
			delete(s.flying, m.ID)
		}
		s.mu.Unlock()
	}()
	return nil
}

// begin counts a request in, unless the mount has ended.
func (s *Server) begin() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.ended {
		return false
	}
	s.wg.Add(1)
	return true
}

// tokens is step 3: each kind of work waits on its own bucket, and never fails. A request a
// process waits on never waits behind what a prefetch drew.
func (s *Server) tokens(ctx context.Context, m *Message) error {
	b := m.Body.(*RequestBody)
	prefetch := m.Flags&FlagPrefetch != 0
	switch m.Op {
	case OpFsync, OpFsyncdir:
		if err := s.lim.fsync.take(ctx, 1); err != nil {
			return err
		}
	case OpRead:
		if prefetch {
			if err := s.lim.prefetch.take(ctx, 1); err != nil {
				return err
			}
			return s.lim.readIdle(ctx, int(b.Size))
		}
		if err := s.lim.ops.take(ctx, 1); err != nil {
			return err
		}
		return s.lim.read(ctx, int(b.Size))
	case OpBulkread:
		if prefetch {
			return nil // each of its files draws on the prefetch bucket, and is left out when that is empty
		}
	case OpWrite:
		if err := s.lim.ops.take(ctx, 1); err != nil {
			return err
		}
		return s.lim.wrote(ctx, len(b.Data))
	case OpBulkwrite, OpBulkunlink: // the ops bucket counts per file (§4, as amended for W4)
		if err := s.lim.ops.take(ctx, float64(bulkEntries(m))); err != nil {
			return err
		}
		return s.lim.wrote(ctx, bulkBytes(b))
	}
	return s.lim.ops.take(ctx, 1)
}

// runPlain runs a request that changes nothing. Its reply belongs to the stream it came on: after
// a reattach the daemon asks again, and the request is run again from its start.
func (s *Server) runPlain(ctx context.Context, st *stream, f *flight, m *Message, arrived time.Time) {
	epoch := st.epoch
	err := s.tokens(ctx, m)
	f.started.Store(true)
	if err != nil || ctx.Err() != nil {
		s.reply(epoch, m, fail(EINTR), false) // cancelled before it began (§6.4.4)
		return
	}
	started := time.Now()
	var locked time.Duration // waiting for viewMu is queueing, not work
	defer func() { s.stats.op(m.Op, started.Sub(arrived)+locked, time.Since(started)-locked) }()
	switch m.Op {
	case OpTree:
		s.opTree(ctx, epoch, m)
	case OpListdir:
		s.opListdir(ctx, epoch, m)
	case OpBulkread:
		s.opBulkread(ctx, m, func(body *ReplyBody, more bool) { s.reply(epoch, m, body, more) })
	case OpRead:
		buf := readBufs.Get().(*[MaxReadSize]byte)
		body := s.opRead(m.Body.(*RequestBody), buf[:])
		s.lim.unread(int(m.Body.(*RequestBody).Size) - len(body.Data))
		s.reply(epoch, m, body, false) // encodes a copy: buf is free after it
		readBufs.Put(buf)
	case OpFsync, OpFsyncdir, OpStatfs:
		s.reply(epoch, m, s.perform(ctx, m, nil), false)
	default: // LOOKUP, GETATTR, READLINK, OPEN: an answer the daemon keeps, so under the view
		locked = s.viewRLock()
		s.reply(epoch, m, s.perform(ctx, m, nil), false)
		s.viewMu.RUnlock()
	}
}

// mutWorker runs admitted mutating requests one at a time in arrival order.
func (s *Server) mutWorker() {
	defer close(s.mutDone)
	for {
		s.mutMu.Lock()
		for len(s.mutQ) == 0 && s.ctx.Err() == nil {
			s.mutCond.Wait()
		}
		if len(s.mutQ) == 0 {
			s.mutMu.Unlock()
			return
		}
		job := s.mutQ[0]
		s.mutQ[0] = mutJob{}
		s.mutQ = s.mutQ[1:]
		if len(s.mutQ) == 0 {
			s.mutQ = nil
		}
		s.mutMu.Unlock()
		s.runMutating(job.ctx, job.m, job.arrived)
		job.cancel()
		job.release()
		s.wg.Done()
	}
}

// runMutating runs a request that changes the worktree, at most once (§6.4): its reply is entered
// in the id table before it is sent, and goes to the stream that last asked for it.
func (s *Server) runMutating(ctx context.Context, m *Message, arrived time.Time) {
	finish := func(body *ReplyBody) {
		errno := Errno(body.Errno)
		if bulkOp(m.Op) {
			s.recordBulkRefusals(m, body)
		} else if errno != OK {
			s.recordRefusal(m, errno)
		}
		wire := s.encodeReply(m, body, false)
		if asked, ok := s.ids.finish(m.ID, wire, errno); ok {
			s.send(asked, wire)
		}
	}
	err := s.tokens(ctx, m)
	s.mutateMu.Lock()
	defer s.mutateMu.Unlock()
	defer s.lim.finishReservation()
	started := time.Now()
	var locked time.Duration // waiting for viewMu is queueing, not work
	defer func() { s.stats.op(m.Op, started.Sub(arrived)+locked, time.Since(started)-locked) }()
	if err != nil || !s.ids.begin(m.ID, ctx) {
		finish(fail(EINTR)) // cancelled before it was applied (§6.4.4), or the mount ended
		return
	}
	s.sendMode(false)
	if s.refuses() {
		finish(fail(EROFS)) // step 4 (E43)
		return
	}
	if s.cfg.RefreshGitEnv != nil {
		if env, changed := s.cfg.RefreshGitEnv(); changed {
			s.git = newGitConfig(s.root.final, env)
		}
	}
	computed, err := s.git.current()
	if err != nil {
		s.logf("mount: git's configuration could not be read: %v", err)
		finish(fail(EIO))
		return
	}
	// Hold the read side from the final observation through ids.finish and enqueue.
	viewHeld := false
	lockView := func() {
		locked = s.viewRLock()
		viewHeld = true
	}
	switch m.Op {
	case OpWrite:
		finish(s.opWrite(m.Body.(*RequestBody), computed, lockView))
	case OpBulkwrite, OpBulkunlink:
		finish(s.applyBulk(m, computed, lockView))
	case OpUnlink, OpRmdir, OpRename: // their replies carry nothing the daemon keeps
		finish(s.perform(ctx, m, computed))
	default:
		lockView()
		finish(s.perform(ctx, m, computed))
	}
	if viewHeld {
		s.viewMu.RUnlock()
	}
}

// viewRLock takes the view's read side for a request and returns how long that waited.
func (s *Server) viewRLock() time.Duration {
	t := time.Now()
	s.viewWaiting.Add(1)
	s.viewMu.RLock()
	s.viewWaiting.Add(-1)
	return time.Since(t)
}

// sendMode tells the daemon when the gate's answer has changed (§6.7.4), or in any case.
func (s *Server) sendMode(always bool) {
	refused := s.refuses()
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.cur == nil || (!always && refused == s.modeSent) {
		return
	}
	s.modeSent = refused
	if wire, err := EncodeMessage(&Message{Type: MsgTypeMode, Body: &ModeBody{Refused: refused}}); err == nil {
		s.enqueueLocked(wire)
	}
}

// ---- the barrier (§6.3.8) ----

// Barrier makes the daemon's view current before a command of the mounting session starts: the
// watcher is drained as for a PING, what that yields is sent, then BARRIER, and the daemon's
// answer is awaited for at most 3 s (§4). It returns false when no answer came in time; the caller
// then starts the command with BarrierNote.
func (s *Server) Barrier(ctx context.Context) bool {
	s.mu.Lock()
	if s.ended {
		s.mu.Unlock()
		return false
	}
	s.barrierNext++
	id := s.barrierNext
	ch := make(chan struct{})
	s.barriers[id] = ch
	s.barrierAsk = append(s.barrierAsk, id)
	s.mu.Unlock()
	s.kick()
	t := time.NewTimer(s.tune.barrierWait)
	defer t.Stop()
	select {
	case <-ch:
		return true
	case <-t.C:
	case <-ctx.Done():
	case <-s.done:
	}
	s.mu.Lock()
	delete(s.barriers, id)
	for i, pending := range s.barrierAsk {
		if pending == id {
			s.barrierAsk = append(s.barrierAsk[:i], s.barrierAsk[i+1:]...)
			break
		}
	}
	s.mu.Unlock()
	return false
}

// ---- the loop behind the change stream ----

func (s *Server) pollWatcher() {
	for {
		if s.w.wait() != nil {
			return
		}
		select {
		case s.ready <- struct{}{}:
		case <-s.done:
			return
		}
		select {
		case <-s.resume:
		case <-s.done:
			return
		}
	}
}

// loop is the one place the change stream is produced from. Nothing is produced while no stream
// is up or the stream is not taking what is queued: events then only gather, a path at a time, so
// what the runner has sent stays equal to what the daemon was told.
func (s *Server) loop() {
	defer close(s.loopDone)
	timer := time.NewTimer(time.Hour)
	defer timer.Stop()
	var (
		readable     bool
		coalesceAt   time.Time
		lastDrain    time.Time
		nextGate     time.Time
		maintenance  chan struct{}
		nextSweep    = s.clk.now().Add(s.tune.sweepEvery)
		keys         []string
		flags        map[string]int
		inlineBudget int
		owedPings    []ping
		owedBars     []uint64
	)
	// Only one optional disk pass may run. Join it before Close releases the root and watcher.
	defer func() {
		if maintenance != nil {
			<-maintenance
		}
	}()
	for {
		now := s.clk.now()
		s.mu.Lock()
		attached := s.cur != nil
		produce := attached && s.controlRoomLocked()
		asked := len(s.pings) > 0 || len(s.barrierAsk) > 0
		s.mu.Unlock()

		if attached && !now.Before(nextGate) {
			s.sendMode(false)
			nextGate = now.Add(gateEvery)
		}

		// A drain: what the watcher has queued now, and no more.
		// Finish the previous snapshot before promising a PONG for a newer one.
		askDrain := produce && asked && len(keys) == 0 && len(owedPings) == 0 && len(owedBars) == 0
		if !now.Before(lastDrain.Add(drainEvery)) && ((readable && !now.Before(coalesceAt)) || askDrain) {
			lastDrain = now
			if askDrain {
				s.mu.Lock()
				owedPings, s.pings = append(owedPings, s.pings...), nil
				owedBars, s.barrierAsk = append(owedBars, s.barrierAsk...), nil
				s.mu.Unlock()
			}
			drainStart := time.Now()
			events := s.w.drain()
			s.applyEvents(events)
			s.stats.drained(time.Since(drainStart), len(events))
			s.mu.Lock()
			overflow := s.wantRescan && produce
			if overflow {
				s.wantRescan = false
			}
			s.mu.Unlock()
			if overflow {
				s.startScan(true)
			}
			if readable {
				readable, coalesceAt = false, time.Time{}
				select {
				case s.resume <- struct{}{}:
				case <-s.done:
					return
				}
			}
		}

		if produce {
			// The paths the events named are read again and sent; then the PONGs and barriers
			// whose drain this was.
			if len(keys) == 0 {
				keys, flags = s.takeDirty()
				inlineBudget = s.tune.inline
			}
			if len(keys) > 0 {
				keys = s.refreshPass(keys, flags, &inlineBudget)
			}
			if len(keys) == 0 {
				s.answer(owedPings, owedBars)
				owedPings, owedBars = nil, nil
			}

			if maintenance == nil && len(keys) == 0 {
				s.mu.Lock()
				rescan := s.wantRescan
				s.wantRescan = false
				asked = len(s.pings) > 0 || len(s.barrierAsk) > 0
				waiting := len(s.expandQ) > 0
				settle := s.nextSettleLocked()
				s.mu.Unlock()
				if rescan {
					s.startScan(true)
				}
				if !now.Before(nextSweep) {
					nextSweep = now.Add(s.tune.sweepEvery)
					s.startScan(false)
				}
				s.mu.Lock()
				scanning := s.scan != nil
				s.mu.Unlock()
				var pass func()
				hist := &s.stats.walkStep
				switch {
				case asked: // the next drain takes priority
				case !settle.IsZero() && !now.Before(settle):
					pass = s.settleDueNow
					hist = &s.stats.refreshPass
				case now.Before(s.walkAt):
				case waiting:
					pass = s.expandWaiting
				case scanning:
					pass = s.scanStep
				}
				if pass != nil {
					done := make(chan struct{})
					maintenance = done
					go func() {
						start := time.Now()
						pass()
						s.stats.sample(hist, time.Since(start))
						close(done)
					}()
				}
			}
		}

		// When to look again.
		now = s.clk.now()
		wake := now.Add(time.Hour)
		soon := func(t time.Time) {
			if !t.IsZero() && t.Before(wake) {
				wake = t
			}
		}
		s.mu.Lock()
		attached = s.cur != nil
		produce = attached && s.controlRoomLocked()
		asked = len(s.pings) > 0 || len(s.barrierAsk) > 0
		walkWork := len(s.expandQ) > 0 || s.scan != nil
		nextSettle := s.nextSettleLocked()
		more := len(s.dirty) > 0 || s.wantRescan
		s.mu.Unlock()
		if readable {
			when := coalesceAt
			if earliest := lastDrain.Add(drainEvery); earliest.After(when) {
				when = earliest
			}
			soon(when)
		}
		if attached {
			soon(nextGate)
		}
		if produce {
			if asked && len(keys) == 0 {
				soon(lastDrain.Add(drainEvery))
			}
			if more || len(keys) > 0 {
				soon(now)
			}
			if maintenance == nil && !asked && walkWork {
				soon(s.walkAt)
				if s.walkAt.Before(now) {
					soon(now)
				}
			}
			if maintenance == nil && !asked {
				soon(nextSettle)
				soon(nextSweep)
			}
		}
		timer.Reset(max(wake.Sub(now), 0))
		select {
		case <-s.done:
			return
		case <-s.ready:
			readable = true
			if coalesceAt.IsZero() {
				coalesceAt = s.clk.now().Add(coalesceDelay)
			}
		case <-s.kickCh:
		case <-maintenance:
			maintenance = nil
		case <-timer.C:
		}
	}
}

// answer sends the PONGs and BARRIERs owed after a drain's changes (§6.3.8), on the ordered stream.
func (s *Server) answer(pings []ping, bars []uint64) {
	if len(pings) == 0 && len(bars) == 0 {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.cur == nil {
		// The stream went down first: its PINGs went with it; a barrier is asked again.
		s.barrierAsk = append(bars, s.barrierAsk...)
		return
	}
	for _, p := range pings {
		if p.epoch != s.cur.epoch {
			continue
		}
		s.pingsWaiting--
		if wire, err := EncodeMessage(&Message{Type: MsgTypePong, Body: &PingBody{Clock: p.clock}}); err == nil {
			s.enqueueLocked(wire)
			s.stats.ponged(time.Since(p.at))
		}
	}
	for _, id := range bars {
		if s.barriers[id] == nil {
			continue // given up on
		}
		if wire, err := EncodeMessage(&Message{Type: MsgTypeBarrier, ID: id, Body: &struct{}{}}); err == nil {
			s.enqueueLocked(wire)
		}
	}
}

// ---- what the mount's result says ----

// TreeDone is closed once the daemon's TREE has been walked: the count of Unwatched is whole then.
func (s *Server) TreeDone() <-chan struct{} { return s.treeCh }

// Unwatched returns how many of the directories the mount shows have no watch (§6.3.8), how many
// it shows in all, and the user's inotify limit as read at mount.
func (s *Server) Unwatched() (unwatched, total, limit int) {
	s.mu.Lock()
	defer s.mu.Unlock()
	watched := 0
	for _, st := range s.dirs {
		if !st.repo {
			watched++
		}
	}
	return s.unwatched, s.unwatched + watched, s.watchLimit
}

// WatchNote is the sentence the mount's result carries when some directories are not watched.
func WatchNote(unwatched, total, limit int) string {
	if unwatched <= 0 {
		return ""
	}
	return fmt.Sprintf("%d of %d directories are not watched on this machine (its inotify limit is %d); files in them are read from the runner on every request. Exclude them, make them local, or raise `fs.inotify.max_user_watches`.", unwatched, total, limit)
}

// ClockOffset is the sandbox's clock minus this machine's, as OPEN and READY measured it (§6.7.8).
func (s *Server) ClockOffset() time.Duration {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.offset
}

// ClockNote is the sentence the mount's result carries when the two clocks are over 2 s apart.
func ClockNote(offset time.Duration) string {
	if offset >= -skewNoteOver && offset <= skewNoteOver {
		return ""
	}
	side := "ahead of this machine's"
	if offset < 0 {
		side, offset = "behind this machine's", -offset
	}
	return fmt.Sprintf("The sandbox's clock is %d s %s; make and other tools that compare file times may rebuild or skip files.", int64(offset.Round(time.Second)/time.Second), side)
}
