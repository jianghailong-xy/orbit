package main

import (
	"crypto/sha256"
	"encoding/json"
	"log"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"

	"b1cspike/wire"

	"golang.org/x/sys/unix"
)

// server is the runner stand-in's file server over one directory (plan sections 6.3.5 and 6.7): one openat2 walk per
// request, mutating requests applied in order and entered in an id table, rate limits, and the change stream.
type server struct {
	root   string
	rootFd int
	out    *wire.Writer
	w      *watcher

	applyMu sync.RWMutex // mutations hold it shared; a CHANGE batch is read and sent under it exclusively
	mutQ    chan *wire.Msg
	sem     chan struct{}

	opsLimit   *bucket
	writeLimit *bucket
	readLimit  *bucket

	tableMu sync.Mutex
	table   map[uint64][sha256.Size]byte

	seq     uint64 // change-stream sequence
	shadow  map[string]wire.Attr
	shadowT map[string]string

	barrierMu   sync.Mutex
	barrierWait map[uint64]chan struct{}
	barrierID   uint64

	st serverStats
}

type opStat struct {
	Count   int64   `json:"count"`
	TotalMs float64 `json:"totalMs"`
	MaxMs   float64 `json:"maxMs"`
}

type serverStats struct {
	mu           sync.Mutex
	Ops          map[string]*opStat `json:"ops"`
	Errors       map[string]int64   `json:"errors"`
	LimiterMs    float64            `json:"limiterWaitMs"`
	AppliedMut   int64              `json:"appliedMutating"`
	HighestMutID uint64             `json:"highestMutatingId"`
	ChangeMsgs   int64              `json:"changeMessages"`
	ChangeRecs   int64              `json:"changeRecords"`
	Events       int64              `json:"inotifyEvents"`
	Overflows    int64              `json:"inotifyOverflows"`
	RescanMs     []float64          `json:"rescanMs"`
	Pings        int64              `json:"pings"`
	Watches      int                `json:"watches"`
	TreeEntries  int                `json:"treeEntries"`
	TreeBytes    int                `json:"treeBytes"`
	TreeWalkMs   float64            `json:"treeWalkMs"`
	WatchSetupMs float64            `json:"watchSetupMs"`
}

func (s *serverStats) op(name string, d time.Duration, errno syscall.Errno) {
	ms := float64(d) / 1e6
	s.mu.Lock()
	o := s.Ops[name]
	if o == nil {
		o = &opStat{}
		s.Ops[name] = o
	}
	o.Count++
	o.TotalMs += ms
	if ms > o.MaxMs {
		o.MaxMs = ms
	}
	if errno != 0 {
		s.Errors[name+" "+errno.Error()]++
	}
	s.mu.Unlock()
}

// bucket is a token bucket that delays, never refuses (section 4).
type bucket struct {
	mu    sync.Mutex
	rate  float64
	burst float64
	have  float64
	last  time.Time
}

func newBucket(rate, burst float64) *bucket {
	return &bucket{rate: rate, burst: burst, have: burst, last: time.Now()}
}

func (b *bucket) wait(n float64) time.Duration {
	if b == nil || b.rate <= 0 {
		return 0
	}
	b.mu.Lock()
	now := time.Now()
	b.have += now.Sub(b.last).Seconds() * b.rate
	if b.have > b.burst {
		b.have = b.burst
	}
	b.last = now
	b.have -= n
	var d time.Duration
	if b.have < 0 {
		d = time.Duration(-b.have / b.rate * float64(time.Second))
	}
	b.mu.Unlock()
	if d > 0 {
		time.Sleep(d)
	}
	return d
}

const resolve = unix.RESOLVE_NO_SYMLINKS | unix.RESOLVE_BENEATH | unix.RESOLVE_NO_XDEV

func hidden(p []string) bool {
	for _, c := range p {
		if c == ".git" {
			return true
		}
	}
	return false
}

// open is the walk: one openat2 from the worktree's root that follows no link and crosses no mount.
func (s *server) open(p []string, flags int, mode uint32) (int, error) {
	if hidden(p) {
		return -1, unix.ENOENT
	}
	rel := "."
	if len(p) > 0 {
		rel = strings.Join(p, "/")
	}
	how := unix.OpenHow{Flags: uint64(flags | unix.O_CLOEXEC), Mode: uint64(mode), Resolve: resolve}
	for {
		fd, err := unix.Openat2(s.rootFd, rel, &how)
		if err == unix.EINTR || err == unix.EAGAIN {
			continue
		}
		return fd, err
	}
}

func attrOf(st *unix.Stat_t) wire.Attr {
	return wire.Attr{Mode: st.Mode, Nlink: uint32(st.Nlink), Size: uint64(st.Size),
		Mtime: st.Mtim.Sec*1e9 + st.Mtim.Nsec, Ctime: st.Ctim.Sec*1e9 + st.Ctim.Nsec, Ino: st.Ino, Dev: st.Dev}
}

func (s *server) statAt(dfd int, name string) (wire.Attr, string, error) {
	var st unix.Stat_t
	if err := unix.Fstatat(dfd, name, &st, unix.AT_SYMLINK_NOFOLLOW); err != nil {
		return wire.Attr{}, "", err
	}
	target := ""
	if st.Mode&unix.S_IFMT == unix.S_IFLNK {
		buf := make([]byte, 4096)
		if n, err := unix.Readlinkat(dfd, name, buf); err == nil {
			target = string(buf[:n])
		}
	}
	return attrOf(&st), target, nil
}

// statPath reads one object through the walk.
func (s *server) statPath(p []string) (wire.Attr, string, error) {
	if len(p) == 0 {
		var st unix.Stat_t
		if err := unix.Fstat(s.rootFd, &st); err != nil {
			return wire.Attr{}, "", err
		}
		return attrOf(&st), "", nil
	}
	fd, err := s.open(p, unix.O_PATH|unix.O_NOFOLLOW, 0)
	if err != nil {
		return wire.Attr{}, "", err
	}
	defer unix.Close(fd)
	var st unix.Stat_t
	if err := unix.Fstat(fd, &st); err != nil {
		return wire.Attr{}, "", err
	}
	target := ""
	if st.Mode&unix.S_IFMT == unix.S_IFLNK {
		buf := make([]byte, 4096)
		if n, err := unix.Readlinkat(fd, "", buf); err == nil {
			target = string(buf[:n])
		}
	}
	return attrOf(&st), target, nil
}

func (s *server) parent(p []string) (int, string, error) {
	if len(p) == 0 {
		return -1, "", unix.EINVAL
	}
	if hidden(p) {
		return -1, "", unix.EPERM
	}
	dfd, err := s.open(p[:len(p)-1], unix.O_PATH|unix.O_DIRECTORY, 0)
	return dfd, p[len(p)-1], err
}

func errnoOf(err error) syscall.Errno {
	if err == nil {
		return 0
	}
	if e, ok := err.(syscall.Errno); ok {
		return e
	}
	return syscall.EIO
}

func (s *server) reply(m *wire.Msg, errno syscall.Errno, body func(e *wire.Enc)) {
	e := wire.Enc{B: make([]byte, 0, 96)}
	e.U32(uint32(errno))
	if errno == 0 && body != nil {
		body(&e)
	}
	_ = s.out.Send(&wire.Msg{Type: wire.TReply, Op: m.Op, ID: m.ID, Body: e.B})
}

func (s *server) dispatch(m *wire.Msg) {
	if wire.Mutating(m.Op) {
		s.mutQ <- m
		return
	}
	s.sem <- struct{}{}
	go func() {
		defer func() { <-s.sem }()
		t0 := time.Now()
		lim := s.opsLimit.wait(1)
		errno := s.serveRead(m)
		s.st.op(wire.OpNames[m.Op], time.Since(t0)-lim, errno)
		s.addLimiter(lim)
	}()
}

func (s *server) addLimiter(d time.Duration) {
	if d > 0 {
		s.st.mu.Lock()
		s.st.LimiterMs += float64(d) / 1e6
		s.st.mu.Unlock()
	}
}

// mutator applies mutating requests one at a time, in the order they arrived, each entered in the id table first.
func (s *server) mutator() {
	for m := range s.mutQ {
		t0 := time.Now()
		lim := s.opsLimit.wait(1)
		digest := sha256.Sum256(m.Body)
		s.tableMu.Lock()
		s.table[m.ID] = digest
		for id := range s.table {
			if id < m.Floor {
				delete(s.table, id)
			}
		}
		s.tableMu.Unlock()
		s.applyMu.RLock()
		errno, wlim := s.applyMut(m)
		s.applyMu.RUnlock()
		lim += wlim
		s.st.op(wire.OpNames[m.Op], time.Since(t0)-lim, errno)
		s.addLimiter(lim)
		s.st.mu.Lock()
		s.st.AppliedMut++
		if m.ID > s.st.HighestMutID {
			s.st.HighestMutID = m.ID
		}
		s.st.mu.Unlock()
	}
}

func (s *server) applyMut(m *wire.Msg) (syscall.Errno, time.Duration) {
	d := wire.Dec{B: m.Body}
	var lim time.Duration
	fail := func(err error) (syscall.Errno, time.Duration) {
		en := errnoOf(err)
		s.reply(m, en, nil)
		return en, lim
	}
	switch m.Op {
	case wire.OpWrite:
		p, ino, off := d.Path(), d.Uv(), d.U64()
		data := d.Rest()
		lim = s.writeLimit.wait(float64(len(data)))
		flags := unix.O_WRONLY | unix.O_NOFOLLOW
		if m.Flags&wire.FAppend != 0 {
			flags |= unix.O_APPEND
		}
		fd, err := s.open(p, flags, 0)
		if err != nil {
			return fail(err)
		}
		defer unix.Close(fd)
		var st unix.Stat_t
		if err := unix.Fstat(fd, &st); err != nil {
			return fail(err)
		}
		if ino != 0 && st.Ino != ino {
			return fail(unix.ESTALE)
		}
		before := attrOf(&st)
		done := 0
		for done < len(data) {
			var n int
			if m.Flags&wire.FAppend != 0 {
				n, err = unix.Write(fd, data[done:])
			} else {
				n, err = unix.Pwrite(fd, data[done:], int64(off)+int64(done))
			}
			if err == unix.EINTR {
				continue
			}
			if err != nil {
				return fail(err)
			}
			done += n
		}
		_ = unix.Fstat(fd, &st)
		after := attrOf(&st)
		s.reply(m, 0, func(e *wire.Enc) { e.U32(uint32(done)); e.Attr(&before); e.Attr(&after) })
	case wire.OpCreate:
		p, mode := d.Path(), d.U32()
		dfd, name, err := s.parent(p)
		if err != nil {
			return fail(err)
		}
		defer unix.Close(dfd)
		flags := unix.O_WRONLY | unix.O_CREAT | unix.O_NOFOLLOW | unix.O_CLOEXEC
		if m.Flags&wire.FExcl != 0 {
			flags |= unix.O_EXCL
		}
		if m.Flags&wire.FTrunc != 0 {
			flags |= unix.O_TRUNC
		}
		fd, err := unix.Openat(dfd, name, flags, mode&0o7777)
		if err != nil {
			return fail(err)
		}
		var st unix.Stat_t
		_ = unix.Fstat(fd, &st)
		unix.Close(fd)
		a := attrOf(&st)
		s.reply(m, 0, func(e *wire.Enc) { e.Attr(&a) })
	case wire.OpMkdir:
		p, mode := d.Path(), d.U32()
		dfd, name, err := s.parent(p)
		if err != nil {
			return fail(err)
		}
		defer unix.Close(dfd)
		if err := unix.Mkdirat(dfd, name, mode&0o7777); err != nil {
			return fail(err)
		}
		a, _, _ := s.statAt(dfd, name)
		s.w.addDir(strings.Join(p, "/")) // watched at once, so nothing made inside it is missed
		s.reply(m, 0, func(e *wire.Enc) { e.Attr(&a) })
	case wire.OpSymlink:
		p, target := d.Path(), d.Str()
		dfd, name, err := s.parent(p)
		if err != nil {
			return fail(err)
		}
		defer unix.Close(dfd)
		if err := unix.Symlinkat(target, dfd, name); err != nil {
			return fail(err)
		}
		a, _, _ := s.statAt(dfd, name)
		s.reply(m, 0, func(e *wire.Enc) { e.Attr(&a) })
	case wire.OpUnlink, wire.OpRmdir:
		p := d.Path()
		dfd, name, err := s.parent(p)
		if err != nil {
			return fail(err)
		}
		defer unix.Close(dfd)
		fl := 0
		if m.Op == wire.OpRmdir {
			fl = unix.AT_REMOVEDIR
		}
		if err := unix.Unlinkat(dfd, name, fl); err != nil {
			return fail(err)
		}
		s.reply(m, 0, nil)
	case wire.OpRename:
		from, to, fl := d.Path(), d.Path(), d.U32()
		d1, n1, err := s.parent(from)
		if err != nil {
			return fail(err)
		}
		defer unix.Close(d1)
		d2, n2, err := s.parent(to)
		if err != nil {
			return fail(err)
		}
		defer unix.Close(d2)
		if err := unix.Renameat2(d1, n1, d2, n2, uint(fl)); err != nil {
			return fail(err)
		}
		a, _, _ := s.statAt(d2, n2)
		s.reply(m, 0, func(e *wire.Enc) { e.Attr(&a) })
	case wire.OpSetattr:
		p, ino, valid, size, mode, atime, mtime := d.Path(), d.Uv(), d.U32(), d.U64(), d.U32(), int64(d.U64()), int64(d.U64())
		dfd, name, err := s.parent(p)
		if err != nil {
			return fail(err)
		}
		defer unix.Close(dfd)
		cur, _, err := s.statAt(dfd, name)
		if err != nil {
			return fail(err)
		}
		if ino != 0 && cur.Ino != ino {
			return fail(unix.ESTALE)
		}
		if cur.Mode&unix.S_IFMT == unix.S_IFLNK && valid&(SetSize|SetMode) != 0 {
			return fail(unix.EPERM)
		}
		if valid&SetSize != 0 {
			fd, err := unix.Openat(dfd, name, unix.O_WRONLY|unix.O_NOFOLLOW|unix.O_CLOEXEC, 0)
			if err != nil {
				return fail(err)
			}
			err = unix.Ftruncate(fd, int64(size))
			unix.Close(fd)
			if err != nil {
				return fail(err)
			}
		}
		if valid&SetMode != 0 {
			if err := unix.Fchmodat(dfd, name, mode&0o7777, 0); err != nil {
				return fail(err)
			}
		}
		if valid&(SetAtime|SetMtime|SetAtimeNow|SetMtimeNow) != 0 {
			ts := []unix.Timespec{{Nsec: unix.UTIME_OMIT}, {Nsec: unix.UTIME_OMIT}}
			if valid&SetAtimeNow != 0 {
				ts[0].Nsec = unix.UTIME_NOW
			} else if valid&SetAtime != 0 {
				ts[0] = unix.NsecToTimespec(atime)
			}
			if valid&SetMtimeNow != 0 {
				ts[1].Nsec = unix.UTIME_NOW
			} else if valid&SetMtime != 0 {
				ts[1] = unix.NsecToTimespec(mtime)
			}
			if err := unix.UtimesNanoAt(dfd, name, ts, unix.AT_SYMLINK_NOFOLLOW); err != nil {
				return fail(err)
			}
		}
		a, _, _ := s.statAt(dfd, name)
		s.reply(m, 0, func(e *wire.Enc) { e.Attr(&a) })
	case wire.OpOpenTrunc:
		p, ino := d.Path(), d.Uv()
		fd, err := s.open(p, unix.O_WRONLY|unix.O_NOFOLLOW, 0)
		if err != nil {
			return fail(err)
		}
		defer unix.Close(fd)
		var st unix.Stat_t
		_ = unix.Fstat(fd, &st)
		if ino != 0 && st.Ino != ino {
			return fail(unix.ESTALE)
		}
		if err := unix.Ftruncate(fd, 0); err != nil {
			return fail(err)
		}
		_ = unix.Fstat(fd, &st)
		a := attrOf(&st)
		s.reply(m, 0, func(e *wire.Enc) { e.Attr(&a) })
	default:
		return fail(unix.ENOSYS)
	}
	return 0, lim
}

// SETATTR's valid bits.
const (
	SetSize uint32 = 1 << iota
	SetMode
	SetAtime
	SetMtime
	SetAtimeNow
	SetMtimeNow
)

func (s *server) serveRead(m *wire.Msg) syscall.Errno {
	d := wire.Dec{B: m.Body}
	fail := func(err error) syscall.Errno {
		en := errnoOf(err)
		s.reply(m, en, nil)
		return en
	}
	switch m.Op {
	case wire.OpTree:
		return s.tree(m)
	case wire.OpLookup, wire.OpGetattr:
		a, target, err := s.statPath(d.Path())
		if err != nil {
			return fail(err)
		}
		s.reply(m, 0, func(e *wire.Enc) { e.Attr(&a); e.Str(target) })
	case wire.OpListdir:
		p := d.Path()
		ents, err := s.listDir(p)
		if err != nil {
			return fail(err)
		}
		s.reply(m, 0, func(e *wire.Enc) {
			for _, en := range ents {
				e.Str(en.name)
				e.Attr(&en.a)
				e.Str(en.target)
			}
		})
	case wire.OpRead:
		p, ino, off, size := d.Path(), d.Uv(), d.U64(), d.U32()
		if size > 1<<20 {
			size = 1 << 20
		}
		s.addLimiter(s.readLimit.wait(float64(size)))
		fd, err := s.open(p, unix.O_RDONLY|unix.O_NOFOLLOW, 0)
		if err != nil {
			return fail(err)
		}
		defer unix.Close(fd)
		var st unix.Stat_t
		if err := unix.Fstat(fd, &st); err != nil {
			return fail(err)
		}
		if ino != 0 && st.Ino != ino {
			return fail(unix.ESTALE)
		}
		buf := make([]byte, size)
		n, err := preadFull(fd, buf, int64(off))
		if err != nil {
			return fail(err)
		}
		a := attrOf(&st)
		e := wire.Enc{B: make([]byte, 0, 64)}
		e.U32(0)
		e.Attr(&a)
		_ = s.out.Send(&wire.Msg{Type: wire.TReply, Op: m.Op, ID: m.ID, Body: e.B, Data: buf[:n]})
	case wire.OpBulkRead:
		return s.bulkRead(m, &d)
	case wire.OpFsync, wire.OpFsyncDir:
		p := d.Path()
		fl := unix.O_RDONLY | unix.O_NOFOLLOW
		if m.Op == wire.OpFsyncDir {
			fl |= unix.O_DIRECTORY
		}
		fd, err := s.open(p, fl, 0)
		if err != nil {
			return fail(err)
		}
		defer unix.Close(fd)
		if m.Flags&wire.FDatasync != 0 {
			err = unix.Fdatasync(fd)
		} else {
			err = unix.Fsync(fd)
		}
		if err != nil {
			return fail(err)
		}
		s.reply(m, 0, nil)
	case wire.OpStatfs:
		var st unix.Statfs_t
		if err := unix.Fstatfs(s.rootFd, &st); err != nil {
			return fail(err)
		}
		s.reply(m, 0, func(e *wire.Enc) {
			e.U64(st.Blocks)
			e.U64(st.Bfree)
			e.U64(st.Bavail)
			e.U64(st.Files)
			e.U64(st.Ffree)
			e.U32(uint32(st.Bsize))
			e.U32(uint32(st.Namelen))
		})
	default:
		return fail(unix.ENOSYS)
	}
	return 0
}

func preadFull(fd int, buf []byte, off int64) (int, error) {
	done := 0
	for done < len(buf) {
		n, err := unix.Pread(fd, buf[done:], off+int64(done))
		if err == unix.EINTR {
			continue
		}
		if err != nil {
			return done, err
		}
		if n == 0 {
			break
		}
		done += n
	}
	return done, nil
}

type dirEnt struct {
	name   string
	a      wire.Attr
	target string
}

func (s *server) listDir(p []string) ([]dirEnt, error) {
	fd, err := s.open(p, unix.O_RDONLY|unix.O_DIRECTORY, 0)
	if err != nil {
		return nil, err
	}
	defer unix.Close(fd)
	var out []dirEnt
	buf := make([]byte, 64<<10)
	for {
		n, err := unix.Getdents(fd, buf)
		if err == unix.EINTR {
			continue
		}
		if err != nil {
			return nil, err
		}
		if n == 0 {
			break
		}
		var names []string
		_, _, names = unix.ParseDirent(buf[:n], -1, names)
		for _, name := range names {
			if name == ".git" {
				continue
			}
			a, target, err := s.statAt(fd, name)
			if err != nil {
				continue
			}
			out = append(out, dirEnt{name, a, target})
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].name < out[j].name })
	return out, nil
}

// tree streams every entry the mount shows, breadth first, in chunks of at most 1 MiB. A record is the index of its
// directory (the root is 0; each directory record takes the next index, in order), the name, the attributes and a
// link's target.
func (s *server) tree(m *wire.Msg) syscall.Errno {
	t0 := time.Now()
	type qd struct{ path []string }
	queue := []qd{{nil}}
	e := wire.Enc{B: make([]byte, 0, 1<<20)}
	e.U32(0)
	entries, bytes := 0, 0
	flush := func(more bool) {
		fl := uint32(0)
		if more {
			fl = wire.FMore
		}
		bytes += len(e.B)
		s.addLimiter(s.readLimit.wait(float64(len(e.B))))
		_ = s.out.Send(&wire.Msg{Type: wire.TReply, Op: m.Op, ID: m.ID, Flags: fl, Body: e.B})
		e = wire.Enc{B: make([]byte, 0, 1<<20)}
		e.U32(0)
	}
	shadow := map[string]wire.Attr{}
	shadowT := map[string]string{}
	for di := 0; di < len(queue); di++ {
		ents, err := s.listDir(queue[di].path)
		if err != nil {
			continue
		}
		prefix := strings.Join(queue[di].path, "/")
		for i := range ents {
			en := &ents[i]
			e.Uv(uint64(di))
			e.Str(en.name)
			e.Attr(&en.a)
			if en.a.Mode&unix.S_IFMT == unix.S_IFLNK {
				e.Str(en.target)
			}
			entries++
			full := en.name
			if prefix != "" {
				full = prefix + "/" + en.name
			}
			shadow[full] = en.a
			if en.target != "" {
				shadowT[full] = en.target
			}
			if en.a.Mode&unix.S_IFMT == unix.S_IFDIR {
				np := make([]string, len(queue[di].path)+1)
				copy(np, queue[di].path)
				np[len(np)-1] = en.name
				queue = append(queue, qd{np})
			}
			if len(e.B) > (1<<20)-8192 {
				flush(true)
			}
		}
	}
	flush(false)
	s.w.mu.Lock()
	s.shadow, s.shadowT = shadow, shadowT
	s.w.mu.Unlock()
	s.st.mu.Lock()
	s.st.TreeEntries, s.st.TreeBytes, s.st.TreeWalkMs = entries, bytes, float64(time.Since(t0))/1e6
	s.st.mu.Unlock()
	log.Printf("TREE: %d entries, %d bytes, walked in %s", entries, bytes, time.Since(t0).Round(time.Millisecond))
	return 0
}

// bulkRead returns up to 256 files of one directory, at most 4 MiB in all, leaving out any that changed, vanished or
// is over 256 KiB (section 6.3.5).
func (s *server) bulkRead(m *wire.Msg, d *wire.Dec) syscall.Errno {
	dir := d.Path()
	n := int(d.Uv())
	dfd, err := s.open(dir, unix.O_PATH|unix.O_DIRECTORY, 0)
	if err != nil {
		en := errnoOf(err)
		s.reply(m, en, nil)
		return en
	}
	defer unix.Close(dfd)
	s.addLimiter(s.opsLimit.wait(float64(n)))
	e := wire.Enc{B: make([]byte, 0, 1<<20)}
	e.U32(0)
	total := 0
	send := func(more bool) {
		fl := uint32(0)
		if more {
			fl = wire.FMore
		}
		_ = s.out.Send(&wire.Msg{Type: wire.TReply, Op: m.Op, ID: m.ID, Flags: fl, Body: e.B})
		e = wire.Enc{B: make([]byte, 0, 1<<20)}
		e.U32(0)
	}
	for i := 0; i < n && i < 256; i++ {
		name, ino, size, mtime, ctime := d.Str(), d.Uv(), d.Uv(), int64(d.U64()), int64(d.U64())
		if d.Err != nil {
			break
		}
		var a wire.Attr
		var data []byte
		ok := false
		if name != ".git" && !strings.Contains(name, "/") {
			if fd, err := unix.Openat(dfd, name, unix.O_RDONLY|unix.O_NOFOLLOW|unix.O_CLOEXEC, 0); err == nil {
				var st unix.Stat_t
				if unix.Fstat(fd, &st) == nil {
					a = attrOf(&st)
					if a.Mode&unix.S_IFMT == unix.S_IFREG && a.Ino == ino && a.Size == size && a.Mtime == mtime && a.Ctime == ctime &&
						a.Size <= 256<<10 && total+int(a.Size) <= 4<<20 {
						data = make([]byte, a.Size)
						if rn, err := preadFull(fd, data, 0); err == nil && rn == len(data) {
							ok = true
						}
					}
				}
				unix.Close(fd)
			}
		}
		e.Uv(uint64(i))
		if !ok {
			e.U8(1)
			continue
		}
		total += len(data)
		s.addLimiter(s.readLimit.wait(float64(len(data))))
		e.U8(0)
		e.Attr(&a)
		e.Bytes(data)
		if len(e.B) > (1<<20)-(256<<10)-4096 {
			send(true)
		}
	}
	send(false)
	return 0
}

// barrier (section 6.3.8): drain the watcher, send what it yields, then BARRIER, and wait for the daemon's answer.
func (s *server) barrier() time.Duration {
	t0 := time.Now()
	s.w.drain()
	id := atomic.AddUint64(&s.barrierID, 1)
	ch := make(chan struct{})
	s.barrierMu.Lock()
	s.barrierWait[id] = ch
	s.barrierMu.Unlock()
	_ = s.out.Send(&wire.Msg{Type: wire.TBarrier, ID: id})
	select {
	case <-ch:
	case <-time.After(30 * time.Second):
	}
	return time.Since(t0)
}

// drainDaemon asks the daemon to answer once its write-behind queue is empty (the end of a command under W2).
func (s *server) drainDaemon() time.Duration {
	t0 := time.Now()
	id := atomic.AddUint64(&s.barrierID, 1)
	ch := make(chan struct{})
	s.barrierMu.Lock()
	s.barrierWait[id] = ch
	s.barrierMu.Unlock()
	_ = s.out.Send(&wire.Msg{Type: wire.TDrain, ID: id})
	select {
	case <-ch:
	case <-time.After(900 * time.Second):
	}
	return time.Since(t0)
}

// serve reads the daemon's messages in order.
func (s *server) serve(r *wire.Reader) error {
	for {
		m, err := r.Read()
		if err != nil {
			return err
		}
		switch m.Type {
		case wire.TRequest:
			s.dispatch(m)
		case wire.TPing:
			// Freshness (section 6.3.8): drain the watcher, send what it yields, then PONG with the daemon's clock.
			go func(id uint64) {
				s.w.drain()
				_ = s.out.Send(&wire.Msg{Type: wire.TPong, ID: id})
				s.st.mu.Lock()
				s.st.Pings++
				s.st.mu.Unlock()
			}(m.ID)
		case wire.TBarrier, wire.TDrain:
			s.barrierMu.Lock()
			if ch := s.barrierWait[m.ID]; ch != nil {
				close(ch)
				delete(s.barrierWait, m.ID)
			}
			s.barrierMu.Unlock()
		case wire.TEnd:
			return nil
		}
	}
}

func (s *server) statsJSON() []byte {
	s.st.mu.Lock()
	defer s.st.mu.Unlock()
	s.st.Watches = s.w.count()
	b, _ := json.Marshal(&s.st)
	return b
}

func (s *server) resetStats() {
	s.st.mu.Lock()
	s.st.Ops, s.st.Errors = map[string]*opStat{}, map[string]int64{}
	s.st.LimiterMs, s.st.AppliedMut, s.st.ChangeMsgs, s.st.ChangeRecs, s.st.Events, s.st.Pings = 0, 0, 0, 0, 0, 0
	s.st.mu.Unlock()
}
