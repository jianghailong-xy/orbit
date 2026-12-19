package mountfs

import (
	"context"
	"io"
	"math"
	"strings"
	"sync"
	"unicode/utf8"
)

// The runner's nineteen operations (plan §6.3.5), each run through §6.7.2's steps. Everything
// that shows the sandbox an object goes through look, so a request, a listing and the change
// stream give the same answer for it.

// What the mount shows of one name.
const (
	viewAbsent  = iota // nothing there
	viewHidden         // there, and never shown: `.git`, a repository, an excluded or local path
	viewServed         // an entry with attributes
	viewRefused        // listed, and refused with an errno: a mount point, a FIFO, a socket, a device
)

type view struct {
	kind   int
	st     objStat
	errno  Errno
	target string
	repo   bool // hidden because it is an embedded repository, not because of its name
}

// look decides what the mount shows of name in the directory d, whose canonical path is dcanon.
func (s *Server) look(d *dir, dcanon []string, name string) view {
	if !utf8.ValidString(name) || len(d.comps) >= MaxDepth || checkCaps(pathLen(s.root.final), s.root.maxFullPath(), childPath(d.comps, name)) != OK {
		return view{kind: viewHidden} // a name the protocol cannot carry (§3.3)
	}
	st, e := d.stat(name)
	if e != OK {
		return view{kind: viewAbsent}
	}
	if len(dcanon) == 0 && name == ".git" && s.gitView != nil {
		return s.gitView.rootView()
	}
	canon := append(dcanon[:len(dcanon):len(dcanon)], canonical(name))
	if s.pol.hiddenLast(canon, st.typ == ObjTypeDir) {
		return view{kind: viewHidden, st: st}
	}
	if st.foreign {
		return view{kind: viewRefused, st: st, errno: EXDEV} // E28
	}
	if st.reparse {
		return view{kind: viewRefused, st: st, errno: EACCES} // a Windows reparse point: E17, E23, E24
	}
	switch st.typ {
	case ObjTypeFile:
		return view{kind: viewServed, st: st}
	case ObjTypeDir:
		repo, fold := d.childVerdict(name, st)
		if repo {
			return view{kind: viewHidden, st: st, repo: true} // E5
		}
		if fold {
			return view{kind: viewRefused, st: st, errno: EXDEV}
		}
		return view{kind: viewServed, st: st}
	case ObjTypeLink:
		target, e := d.readlink(name)
		if e != OK {
			return view{kind: viewAbsent}
		}
		return view{kind: viewServed, st: st, target: target} // E17, E20
	}
	return view{kind: viewRefused, st: st, errno: EACCES} // E29
}

func attrsOf(st objStat) Attrs {
	return Attrs{Mode: st.mode, Nlink: st.nlink, Size: st.size, Mtime: st.mtime, Atime: st.atime, Ctime: st.ctime}
}

// settled is §6.3.3's rule: the runner's clock, read after the stat, is at least W past the
// change time, and 2 s past one that has no sub-second part.
func (s *Server) settled(ctime int64) bool {
	w := settleW
	if ctime%1e9 == 0 {
		w = settleCoarse
	}
	return s.clk.now().UnixNano()-ctime >= int64(w)
}

func (s *Server) genOf(st objStat) Generation {
	return Generation{ID: st.id, Size: st.size, Mtime: st.mtime, Ctime: st.ctime, Settled: s.settled(st.ctime)}
}

func sameGen(a, b Generation) bool {
	return a.ID == b.ID && a.Size == b.Size && a.Mtime == b.Mtime && a.Ctime == b.Ctime
}

func (s *Server) entryOf(name string, v view) Entry {
	e := Entry{Name: name, Type: v.st.typ}
	if v.kind == viewRefused {
		e.Kind, e.Errno = EntryRefused, uint32(v.errno)
		return e
	}
	e.Kind, e.Attrs, e.Gen, e.Target = EntryServed, attrsOf(v.st), s.genOf(v.st), v.target
	return e
}

func fail(e Errno) *ReplyBody { return &ReplyBody{Errno: uint32(e)} }

// stale is the ESTALE reply that carries what the runner saw (contract §6.4).
func (s *Server) stale(v view) *ReplyBody {
	ent := s.entryOf("", v)
	return &ReplyBody{Errno: ErrStale, Entry: &ent}
}

// What a request means to do with its path's last component.
type intent int

const (
	forRead   intent = iota
	forChange        // mutate an object that exists
	forMake          // make the last component
)

// A target is a request's object: its parent directory, opened by the walk, and its name there.
// The root itself is the root directory with an empty name.
type target struct {
	d      *dir
	dcanon []string
	name   string
	comps  Path
}

func (t *target) close() { t.d.close() }

// resolve runs §6.7.2's steps 5 to 7 on a path: the caps, the canonical-name rules and the walk
// to the parent. makesDir says what a forMake request makes, since a pattern that ends in "/"
// hides directories only.
func (s *Server) resolve(parent Path, name string, in intent, makesDir bool, computed [][]string) (*target, Errno) {
	comps := append(append(make(Path, 0, len(parent)+1), parent...), name)
	if name == "" {
		comps = comps[:len(parent)]
	}
	if e := checkCaps(pathLen(s.root.final), s.root.maxFullPath(), comps); e != OK {
		return nil, e
	}
	canon := canonicalPath(comps)
	dcanon := canon
	if name != "" {
		dcanon = canon[:len(canon)-1]
	}
	if s.pol.hiddenAt(dcanon, true) >= 0 {
		return nil, ENOENT
	}
	if in == forMake && s.pol.hiddenLast(canon, makesDir) {
		return nil, EACCES // E4, and an excluded or local path
	}
	if in != forRead && denied(canon, computed) {
		return nil, EACCES // E31, E32
	}
	if in == forMake && explorerActive(name) {
		return nil, EACCES // E34
	}
	if in == forMake && !portableName(name) {
		return nil, EINVAL // E40
	}
	d, e := s.root.walk(parent)
	if e != OK {
		return nil, e
	}
	return &target{d: d, dcanon: dcanon, name: name, comps: comps}, OK
}

// object resolves a path to an object that exists and that the mount shows. Its errno is ENOENT
// for an absent or hidden one and ESTALE when the file id is not the one the daemon expects
// (§6.3.3); a listed-refused object is returned as its view, for the caller to answer its errno.
func (s *Server) object(p Path, in intent, want FileID, computed [][]string) (*target, view, Errno) {
	if len(p) == 0 {
		t, e := s.resolve(nil, "", in, false, computed)
		if e != OK {
			return nil, view{}, e
		}
		return t, view{kind: viewServed, st: t.d.st}, OK
	}
	t, e := s.resolve(p[:len(p)-1], p[len(p)-1], in, false, computed)
	if e != OK {
		return nil, view{}, e
	}
	v := s.look(t.d, t.dcanon, t.name)
	if v.kind == viewAbsent || v.kind == viewHidden {
		t.close()
		return nil, v, ENOENT
	}
	if want != (FileID{}) && v.st.id != want {
		t.close()
		return nil, v, ESTALE
	}
	return t, v, OK
}

// notFile is the errno for an object that should be a regular file and is not.
func notFile(v view) Errno {
	switch {
	case v.kind == viewRefused:
		return v.errno
	case v.st.typ == ObjTypeDir:
		return EISDIR
	case v.st.typ == ObjTypeLink:
		return ELOOP // E17: an OPEN of a link
	}
	return OK
}

// perform runs one single-reply operation. computed is the denied paths git's configuration
// names, read for a mutating request.
func (s *Server) perform(ctx context.Context, m *Message, computed [][]string) *ReplyBody {
	b := m.Body.(*RequestBody)
	switch m.Op {
	case OpLookup:
		return s.opLookup(b)
	case OpGetattr:
		return s.opGetattr(b)
	case OpReadlink:
		return s.opReadlink(b)
	case OpOpen:
		return s.opOpen(b, computed)
	case OpRead:
		return s.opRead(b, nil)
	case OpCreate:
		return s.opCreate(b, computed)
	case OpMkdir:
		return s.opMkdir(b, computed)
	case OpSymlink:
		return s.opSymlink(b, computed)
	case OpUnlink:
		return s.opRemove(b, computed, false)
	case OpRmdir:
		return s.opRemove(b, computed, true)
	case OpRename:
		return s.opRename(ctx, b, computed)
	case OpSetattr:
		return s.opSetattr(b, computed)
	case OpFsync, OpFsyncdir:
		return s.opFsync(b, m.Op == OpFsyncdir)
	case OpStatfs:
		st := s.lim.statfs()
		return &ReplyBody{Statfs: &st}
	}
	return fail(EIO)
}

func (s *Server) opLookup(b *RequestBody) *ReplyBody {
	if s.isGitPath(childPath(b.Parent, b.Name)) {
		return s.gitLookup(b.Parent, b.Name)
	}
	t, e := s.resolve(b.Parent, b.Name, forRead, false, nil)
	if e != OK {
		return fail(e)
	}
	defer t.close()
	v := s.look(t.d, t.dcanon, t.name)
	if v.kind == viewAbsent || v.kind == viewHidden {
		return fail(ENOENT)
	}
	ent := s.entryOf(b.Name, v)
	return &ReplyBody{Entry: &ent}
}

func (s *Server) opGetattr(b *RequestBody) *ReplyBody {
	if s.isGitPath(b.Path) {
		return s.gitGetattr(b.Path, b.ID)
	}
	t, v, e := s.object(b.Path, forRead, b.ID, nil)
	if e == ESTALE {
		return s.stale(v)
	}
	if e != OK {
		return fail(e)
	}
	defer t.close()
	if v.kind == viewRefused {
		return fail(v.errno)
	}
	a, g := attrsOf(v.st), s.genOf(v.st)
	return &ReplyBody{Attrs: &a, Gen: &g}
}

func (s *Server) opReadlink(b *RequestBody) *ReplyBody {
	if s.isGitPath(b.Path) {
		return s.gitReadlink(b.Path, b.ID)
	}
	t, v, e := s.object(b.Path, forRead, b.ID, nil)
	if e != OK {
		return fail(e)
	}
	defer t.close()
	if v.kind == viewRefused {
		return fail(v.errno)
	}
	if v.st.typ != ObjTypeLink {
		return fail(EINVAL)
	}
	return &ReplyBody{Target: v.target}
}

// opOpen answers an open. Only one with O_TRUNC changes anything (§6.3.5), and it has a
// truncate's checks.
func (s *Server) opOpen(b *RequestBody, computed [][]string) *ReplyBody {
	if s.isGitPath(b.Path) {
		return s.gitOpen(b)
	}
	in := forRead
	if b.OpenTruncate {
		in = forChange
	}
	t, v, e := s.object(b.Path, in, b.ID, computed)
	if e == ESTALE {
		return s.stale(v)
	}
	if e != OK {
		return fail(e)
	}
	defer t.close()
	if e := notFile(v); e != OK {
		return fail(e)
	}
	st := v.st
	if b.OpenTruncate {
		if explorerActive(t.name) {
			return fail(EACCES) // E34
		}
		if st, e = s.truncate(t, v, 0); e != OK {
			return fail(e)
		}
	}
	a, g := attrsOf(st), s.genOf(st)
	return &ReplyBody{Attrs: &a, Gen: &g}
}

// truncate sets a regular file's size, with the checks every truncate has: the link count (E25),
// and for growth the floor and the caps (E46, E47), reserved before it is applied.
func (s *Server) truncate(t *target, v view, size uint64) (objStat, Errno) {
	if v.st.nlink > 1 {
		return objStat{}, EPERM
	}
	if size > math.MaxInt64 {
		return objStat{}, EFBIG
	}
	grow := int64(size) - int64(v.st.size)
	if e := s.lim.reserve(grow, 0); e != OK {
		return objStat{}, e
	}
	f, e := t.d.openFile(t.name, v.st, true, false)
	if e != OK {
		s.lim.release(max(grow, 0), 0)
		return objStat{}, e
	}
	defer f.Close()
	if err := f.Truncate(int64(size)); err != nil {
		s.lim.release(max(grow, 0), 0)
		return objStat{}, errnoOf(err)
	}
	if grow < 0 {
		s.lim.release(-grow, 0)
	}
	return t.d.fstat(f)
}

// readBufs holds READ's buffers (fuse-optimization plan A4d): each is garbage once its reply is
// encoded, and a fresh 1 MiB per READ is what a sequential read otherwise allocates.
var readBufs = sync.Pool{New: func() any { return new([MaxReadSize]byte) }}

// opRead reads into buf when it is given and large enough; the reply's data is then buf's.
func (s *Server) opRead(b *RequestBody, buf []byte) *ReplyBody {
	if s.isGitPath(b.Path) {
		return s.gitRead(b)
	}
	t, v, e := s.object(b.Path, forRead, b.ID, nil)
	if e == ESTALE {
		return s.stale(v)
	}
	if e != OK {
		return fail(e)
	}
	defer t.close()
	if e := notFile(v); e != OK {
		return fail(e)
	}
	data, gen, e := s.readFile(t.d, t.name, v.st, int64(b.Offset), int(b.Size), buf)
	if e != OK {
		return fail(e)
	}
	return &ReplyBody{Gen: &gen, Data: data}
}

// readFile reads part of a regular file and says under which generation: the one after the read,
// marked settled only when it was the same before the read and is settled by §6.3.3's rule, so
// the daemon keeps no bytes that a write during the read could have changed.
func (s *Server) readFile(d *dir, name string, st objStat, off int64, size int, buf []byte) ([]byte, Generation, Errno) {
	f, e := d.openFile(name, st, false, false)
	if e != OK {
		return nil, Generation{}, e
	}
	defer f.Close()
	before, e := d.fstat(f)
	if e != OK {
		return nil, Generation{}, e
	}
	if cap(buf) >= size {
		buf = buf[:size]
	} else {
		buf = make([]byte, size)
	}
	n, err := f.ReadAt(buf, off)
	if err != nil && err != io.EOF {
		return nil, Generation{}, errnoOf(err)
	}
	after, e := d.fstat(f)
	if e != OK {
		return nil, Generation{}, e
	}
	gen := s.genOf(after)
	gen.Settled = gen.Settled && sameGen(gen, s.genOf(before))
	return buf[:n], gen, OK
}

func (s *Server) opWrite(b *RequestBody, computed [][]string, lockView func()) *ReplyBody {
	if s.isGitPath(b.Path) {
		return fail(EROFS)
	}
	t, v, e := s.object(b.Path, forChange, b.ID, computed)
	if e != OK {
		return fail(e)
	}
	defer t.close()
	if e := notFile(v); e != OK {
		return fail(e)
	}
	if v.st.nlink > 1 {
		return fail(EPERM) // E25
	}
	if explorerActive(t.name) {
		return fail(EACCES) // E34
	}
	n := int64(len(b.Data))
	if b.Offset > math.MaxInt64-uint64(n) {
		return fail(EFBIG)
	}
	f, e := t.d.openFile(t.name, v.st, true, b.Append)
	if e != OK {
		return fail(e)
	}
	defer f.Close()
	before, e := t.d.fstat(f)
	if e != OK {
		return fail(e)
	}
	grow := n
	if !b.Append && n != 0 {
		grow = max(int64(b.Offset)+n-int64(before.size), 0)
	}
	if e := s.lim.reserve(grow, 0); e != OK {
		return fail(e)
	}
	var count int
	var err error
	if b.Append {
		count, err = f.Write(b.Data)
	} else {
		count, err = f.WriteAt(b.Data, int64(b.Offset))
	}
	if lockView != nil {
		lockView()
	}
	after, e := t.d.fstat(f)
	if e != OK {
		return fail(e) // retain the reservation when the applied growth cannot be measured
	}
	// The counts take what was applied, not what was asked.
	s.lim.release(grow-max(int64(after.size)-int64(before.size), 0), 0)
	if err != nil && count == 0 {
		return fail(errnoOf(err))
	}
	return &ReplyBody{Count: uint32(count), GenBefore: s.genOf(before), GenAfter: s.genOf(after)}
}

// thirdOfRepo is E6: making HEAD, objects or refs in a directory that already holds the other
// two, names compared in canonical form, would complete a repository.
func (s *Server) thirdOfRepo(d *dir, name string) bool {
	parts := map[string]bool{"head": false, "objects": false, "refs": false}
	canon := canonical(name)
	if _, ok := parts[canon]; !ok {
		return false
	}
	names, e := d.names(s.tune.listingCap)
	if e != OK {
		return true // a directory too large to look through: refuse rather than guess
	}
	for _, n := range names {
		if c := canonical(n); c != canon {
			if _, ok := parts[c]; ok {
				parts[c] = true
			}
		}
	}
	held := 0
	for _, present := range parts {
		if present {
			held++
		}
	}
	return held == 2
}

func (s *Server) opCreate(b *RequestBody, computed [][]string) *ReplyBody {
	if s.isGitPath(childPath(b.Parent, b.Name)) {
		return fail(EROFS)
	}
	t, e := s.resolve(b.Parent, b.Name, forMake, false, computed)
	if e != OK {
		return fail(e)
	}
	defer t.close()
	mode := b.Mode & 0o777
	if mode&0o600 != 0o600 {
		return fail(EPERM) // §5.2: a mode that takes away the owner's access
	}
	v := s.look(t.d, t.dcanon, t.name)
	var st objStat
	switch v.kind {
	case viewHidden:
		return fail(EACCES)
	case viewRefused:
		return fail(v.errno)
	case viewAbsent:
		if s.thirdOfRepo(t.d, t.name) {
			return fail(EACCES)
		}
		if e := s.lim.reserve(0, 1); e != OK {
			return fail(e)
		}
		if st, e = t.d.create(t.name, mode); e != OK {
			s.lim.release(0, 1)
			return fail(e)
		}
	default:
		if b.Exclusive {
			return fail(EEXIST)
		}
		if e := notFile(v); e != OK {
			return fail(e)
		}
		st = v.st
		// CREATE's truncate on an existing regular file (§6.3.5), after a truncate's own checks.
		if b.Truncate {
			if st, e = s.truncate(t, v, 0); e != OK {
				return fail(e)
			}
		}
	}
	a, g := attrsOf(st), s.genOf(st)
	return &ReplyBody{Attrs: &a, Gen: &g}
}

func (s *Server) opMkdir(b *RequestBody, computed [][]string) *ReplyBody {
	if s.isGitPath(childPath(b.Parent, b.Name)) {
		return fail(EROFS)
	}
	t, e := s.resolve(b.Parent, b.Name, forMake, true, computed)
	if e != OK {
		return fail(e)
	}
	defer t.close()
	mode := b.Mode & 0o777
	if mode&0o700 != 0o700 {
		return fail(EPERM)
	}
	switch v := s.look(t.d, t.dcanon, t.name); v.kind {
	case viewHidden:
		return fail(EACCES)
	case viewServed, viewRefused:
		return fail(EEXIST)
	}
	if s.thirdOfRepo(t.d, t.name) {
		return fail(EACCES)
	}
	if e := s.lim.reserve(0, 1); e != OK {
		return fail(e)
	}
	st, e := t.d.mkdir(t.name, mode)
	if e != OK {
		s.lim.release(0, 1)
		return fail(e)
	}
	a, g := attrsOf(st), s.genOf(st)
	return &ReplyBody{Attrs: &a, Gen: &g}
}

// linkTarget resolves a symlink's target lexically from the directory that holds the link (E36).
// ok is false for a target that is absolute or leaves the root (E18).
func linkTarget(dir Path, target string) (Path, bool) {
	if target == "" || strings.HasPrefix(target, "/") {
		return nil, false
	}
	out := append(Path{}, dir...)
	for _, seg := range strings.Split(target, "/") {
		switch seg {
		case "", ".":
		case "..":
			if len(out) == 0 {
				return nil, false
			}
			out = out[:len(out)-1]
		default:
			out = append(out, seg)
		}
	}
	return out, true
}

// linkAllowed is E18 and E19 for a link in dir with the given target: it stays inside the root,
// and does not point to or through `.git`, a hidden path, a denied path or a repository.
func (s *Server) linkAllowed(dir Path, target string, computed [][]string) bool {
	if !utf8.ValidString(target) || strings.ContainsRune(target, 0) {
		return false
	}
	resolved, ok := linkTarget(dir, target)
	if !ok {
		return false
	}
	canon := canonicalPath(resolved)
	if s.pol.hiddenAt(canon, true) >= 0 || denied(canon, computed) {
		return false
	}
	return !s.root.throughRepo(resolved)
}

func (s *Server) opSymlink(b *RequestBody, computed [][]string) *ReplyBody {
	if s.isGitPath(childPath(b.Parent, b.Name)) {
		return fail(EROFS)
	}
	t, e := s.resolve(b.Parent, b.Name, forMake, false, computed)
	if e != OK {
		return fail(e)
	}
	defer t.close()
	if !symlinksServed {
		return fail(EPERM) // E18: a Windows runner makes no symlinks
	}
	if len(b.Target) > maxLinkTarget {
		return fail(ENAMETOOLONG)
	}
	if !s.linkAllowed(b.Parent, b.Target, computed) {
		return fail(EPERM)
	}
	switch v := s.look(t.d, t.dcanon, t.name); v.kind {
	case viewHidden:
		return fail(EACCES)
	case viewServed, viewRefused:
		return fail(EEXIST)
	}
	if s.thirdOfRepo(t.d, t.name) {
		return fail(EACCES)
	}
	if e := s.lim.reserve(0, 1); e != OK {
		return fail(e)
	}
	st, e := t.d.symlink(t.name, b.Target)
	if e != OK {
		s.lim.release(0, 1)
		return fail(e)
	}
	a, g := attrsOf(st), s.genOf(st)
	return &ReplyBody{Attrs: &a, Gen: &g}
}

// freed is what removing an object gives back to the mount's counts (§6.7.5).
func freed(st objStat) int64 {
	if st.typ == ObjTypeFile {
		return int64(st.size)
	}
	return 0
}

// opRemove is UNLINK and RMDIR.
func (s *Server) opRemove(b *RequestBody, computed [][]string, wantDir bool) *ReplyBody {
	if s.isGitPath(childPath(b.Parent, b.Name)) {
		return fail(EROFS)
	}
	t, e := s.resolve(b.Parent, b.Name, forChange, false, computed)
	if e != OK {
		return fail(e)
	}
	defer t.close()
	v := s.look(t.d, t.dcanon, t.name)
	switch {
	case v.kind == viewAbsent || v.kind == viewHidden:
		return fail(ENOENT)
	case v.kind == viewRefused:
		return fail(v.errno)
	case b.ID != (FileID{}) && v.st.id != b.ID:
		return fail(ESTALE)
	case wantDir && v.st.typ != ObjTypeDir:
		return fail(ENOTDIR)
	case !wantDir && v.st.typ == ObjTypeDir:
		return fail(EISDIR)
	}
	if wantDir {
		e = t.d.rmdir(t.name)
	} else {
		e = t.d.unlink(t.name)
	}
	if e != OK {
		return fail(e)
	}
	s.lim.release(freed(v.st), 1)
	return &ReplyBody{}
}

// movable says whether an object may be renamed to the path to: a link must stay inside the root
// from where it lands (E21), and a directory's subtree is walked, at most 10,000 entries, for
// what a rename would carry along (§3.4; E7, E21, E33).
func (s *Server) movable(ctx context.Context, t *target, v view, to Path, computed [][]string) Errno {
	switch v.st.typ {
	case ObjTypeLink:
		if _, ok := linkTarget(t.comps[:len(t.comps)-1], v.target); !ok {
			return EPERM
		}
		if !s.linkAllowed(to[:len(to)-1], v.target, computed) {
			return EPERM
		}
		return OK
	case ObjTypeDir:
	default:
		return OK
	}
	if holdsDenied(canonicalPath(t.comps), computed) || s.pol.holdsLocal(canonicalPath(t.comps)) {
		return EXDEV
	}
	top, e := t.d.openDir(t.name, v.st)
	if e != OK {
		return e
	}
	type item struct {
		d        *dir
		from, to Path
	}
	queue := []item{{top, t.comps, to}}
	defer func() {
		for _, it := range queue {
			it.d.close()
		}
	}()
	seen := 0
	for len(queue) > 0 {
		it := queue[0]
		queue = queue[1:]
		names, e := it.d.names(s.tune.renameWalkCap)
		if e == OK {
			seen += len(names)
		}
		if e != OK || seen > s.tune.renameWalkCap {
			it.d.close()
			return EXDEV
		}
		if err := s.lim.walked(ctx, len(names)); err != nil {
			it.d.close()
			return EINTR
		}
		fromCanon, toCanon := canonicalPath(it.from), canonicalPath(it.to)
		for _, name := range names {
			c := canonical(name)
			here, there := append(fromCanon[:len(fromCanon):len(fromCanon)], c), append(toCanon[:len(toCanon):len(toCanon)], c)
			child := s.look(it.d, fromCanon, name)
			isDir := child.st.typ == ObjTypeDir
			bad := child.kind == viewHidden || child.kind == viewRefused && (child.errno == EXDEV || child.st.reparse) ||
				denied(here, nil) || denied(there, computed) || s.pol.hiddenLast(there, isDir)
			if child.kind == viewServed && child.st.typ == ObjTypeLink {
				_, in := linkTarget(it.from, child.target)
				_, lands := linkTarget(it.to, child.target)
				bad = bad || !in || !lands
			}
			if bad {
				it.d.close()
				return EXDEV
			}
			if child.kind == viewServed && isDir {
				sub, e := it.d.openDir(name, child.st)
				if e != OK {
					it.d.close()
					return EXDEV
				}
				queue = append(queue, item{sub, append(append(Path{}, it.from...), name), append(append(Path{}, it.to...), name)})
			}
		}
		it.d.close()
	}
	return OK
}

func (s *Server) opRename(ctx context.Context, b *RequestBody, computed [][]string) *ReplyBody {
	if s.isGitPath(childPath(b.Parent, b.Name)) || s.isGitPath(childPath(b.ToParent, b.ToName)) {
		return fail(EROFS)
	}
	if b.Flags&^(renameNoReplace|renameExchange) != 0 || b.Flags == renameNoReplace|renameExchange {
		return fail(EINVAL) // RENAME_WHITEOUT included (§5.5)
	}
	exchange := b.Flags&renameExchange != 0
	from, e := s.resolve(b.Parent, b.Name, forChange, false, computed)
	if e != OK {
		return fail(e)
	}
	defer from.close()
	src := s.look(from.d, from.dcanon, from.name)
	switch {
	case src.kind == viewAbsent || src.kind == viewHidden:
		return fail(ENOENT)
	case src.kind == viewRefused:
		return fail(src.errno)
	case b.ID != (FileID{}) && src.st.id != b.ID:
		return fail(ESTALE)
	}
	to, e := s.resolve(b.ToParent, b.ToName, forMake, src.st.typ == ObjTypeDir, computed)
	if e != OK {
		return fail(e)
	}
	defer to.close()
	dst := s.look(to.d, to.dcanon, to.name)
	switch {
	case dst.kind == viewHidden:
		return fail(EACCES)
	case dst.kind == viewRefused:
		return fail(dst.errno)
	case dst.kind == viewAbsent && exchange:
		return fail(ENOENT)
	case dst.kind == viewAbsent && s.thirdOfRepo(to.d, to.name):
		return fail(EACCES)
	}
	if e := s.movable(ctx, from, src, to.comps, computed); e != OK {
		return fail(e)
	}
	if exchange {
		// The other half of an exchange is a rename too, with the same rules.
		if !portableName(from.name) || s.pol.hiddenLast(canonicalPath(from.comps), dst.st.typ == ObjTypeDir) {
			return fail(EINVAL)
		}
		if e := s.movable(ctx, to, dst, from.comps, computed); e != OK {
			return fail(e)
		}
	}
	if e := from.d.rename(from.name, to.d, to.name, b.Flags); e != OK {
		return fail(e)
	}
	if dst.kind == viewServed && dst.st.id != src.st.id && !exchange {
		s.lim.release(freed(dst.st), 1) // a rename over an object frees it
	}
	return &ReplyBody{}
}

func (s *Server) opSetattr(b *RequestBody, computed [][]string) *ReplyBody {
	if len(b.Path) == 0 {
		return fail(EPERM) // E41: the root
	}
	if s.isGitPath(b.Path) {
		return fail(EROFS)
	}
	t, v, e := s.object(b.Path, forChange, b.ID, computed)
	if e == ESTALE {
		return s.stale(v)
	}
	if e != OK {
		return fail(e)
	}
	defer t.close()
	if v.kind == viewRefused {
		return fail(v.errno)
	}
	st := v.st
	mode := b.SetMode & 0o7777
	if b.Valid&SetattrMode != 0 {
		switch {
		case mode&0o7000 != 0: // setuid, setgid, sticky
			return fail(EPERM)
		case st.typ == ObjTypeFile && mode&0o600 != 0o600, st.typ == ObjTypeDir && mode&0o700 != 0o700:
			return fail(EPERM)
		case st.typ == ObjTypeLink:
			return fail(EOPNOTSUPP)
		}
	}
	if b.Valid != 0 && st.typ == ObjTypeFile && st.nlink > 1 {
		return fail(EPERM) // E25
	}
	if b.Valid&SetattrSize != 0 {
		if e := notFile(v); e != OK {
			return fail(e)
		}
		if explorerActive(t.name) {
			return fail(EACCES) // E34
		}
		if _, e := s.truncate(t, v, b.SetSize); e != OK {
			return fail(e)
		}
	}
	if b.Valid&SetattrMode != 0 {
		if e := t.d.setMode(t.name, st, mode); e != OK {
			return fail(e)
		}
	}
	if b.Valid&(SetattrAtime|SetattrMtime) != 0 {
		atimeKind, mtimeKind := b.AtimeKind, b.MtimeKind
		if b.Valid&SetattrAtime == 0 {
			atimeKind = TimeNone
		}
		if b.Valid&SetattrMtime == 0 {
			mtimeKind = TimeNone
		}
		if e := t.d.setTimes(t.name, st, atimeKind, b.Atime, mtimeKind, b.Mtime); e != OK {
			return fail(e)
		}
	}
	if st, e = t.d.stat(t.name); e != OK {
		return fail(e)
	}
	a, g := attrsOf(st), s.genOf(st)
	return &ReplyBody{Attrs: &a, Gen: &g}
}

func (s *Server) opFsync(b *RequestBody, ofDir bool) *ReplyBody {
	if s.isGitPath(b.Path) {
		return s.gitFsync(b, ofDir)
	}
	t, v, e := s.object(b.Path, forRead, b.ID, nil)
	if e != OK {
		return fail(e)
	}
	defer t.close()
	if v.kind == viewRefused {
		return fail(v.errno)
	}
	if ofDir {
		if v.st.typ != ObjTypeDir {
			return fail(ENOTDIR)
		}
		if t.name == "" {
			return fail(t.d.sync())
		}
		d, e := t.d.openDir(t.name, v.st)
		if e != OK {
			return fail(e)
		}
		defer d.close()
		return fail(d.sync())
	}
	if e := notFile(v); e != OK {
		return fail(e)
	}
	f, e := t.d.openFile(t.name, v.st, false, false)
	if e != OK {
		return fail(e)
	}
	defer f.Close()
	return fail(syncFile(f, b.Datasync))
}

// opBulkread reads up to 256 small files of one directory (§6.3.5), each checked by its own name
// (§6.7.2): it is read only if it is a regular file the mount serves, and a name left out is
// named with the reason. The first file is the one a process waits on, unless the request is
// PREFETCH; every other file draws on the prefetch bucket and is left out when that is empty.
func (s *Server) opBulkread(ctx context.Context, m *Message, emit func(*ReplyBody, bool)) {
	b := m.Body.(*RequestBody)
	if s.isGitPath(b.Path) {
		s.gitBulkread(ctx, m, emit)
		return
	}
	t, tv, e := s.object(b.Path, forRead, FileID{}, nil)
	if e == OK {
		defer t.close()
		e = notDir(tv)
	}
	if e != OK {
		emit(fail(e), false)
		return
	}
	d := t.d
	if t.name != "" {
		sub, e := t.d.openDir(t.name, tv.st)
		if e != OK {
			emit(fail(e), false)
			return
		}
		defer sub.close()
		d = sub
	}
	dcanon := canonicalPath(b.Path)
	// Which files to read is decided one by one, in order, as before; only the reads themselves
	// run side by side (bulkReadWorkers, runnerBulkReads), and the replies keep the request's order.
	// A file is handed to the workers as soon as it is decided, so the waited file is being read
	// while the rest are still looked up.
	results := make([]BulkResult, len(b.Names))
	done := make([]chan struct{}, len(b.Names)) // set for a file being read
	next := make(chan bulkRead, len(b.Names))
	var wg sync.WaitGroup
	defer wg.Wait()   // before the directory handle is closed
	defer close(next) // runs first: the workers finish what they were handed
	workers, total := 0, 0
	for i, want := range b.Names {
		res := &results[i]
		res.Name = want.Name
		waited := i == 0 && m.Flags&FlagPrefetch == 0
		haveToken := waited || s.lim.prefetch.try(1)
		var v view
		if haveToken {
			v = s.look(d, dcanon, want.Name)
		}
		switch {
		case !haveToken:
			res.Outcome = BulkPrefetchEmpty
		case v.kind == viewAbsent:
			res.Outcome = BulkChanged
		case v.kind != viewServed || v.st.typ != ObjTypeFile:
			res.Outcome = BulkNotServedFile // a link, a FIFO, a mount point, a hidden name: never opened
		case !sameGen(s.genOf(v.st), want.Gen):
			res.Outcome = BulkChanged
		case v.st.size > bulkFileCap:
			res.Outcome = BulkTooLarge
		case total+int(v.st.size) > bulkTotalCap:
			res.Outcome = BulkPrefetchEmpty // over the request's 4 MiB: the daemon asks again
		case !waited && !s.lim.tryRead(int(v.st.size)):
			res.Outcome = BulkPrefetchEmpty // no bytes to spare for a file nobody waits on
		default:
			if waited && s.lim.read(ctx, int(v.st.size)) != nil {
				return
			}
			// Counted toward the 4 MiB now, by its size: a read that then fails or finds the file
			// changed leaves the rest of the request a little less room, never more.
			total += int(v.st.size)
			done[i] = make(chan struct{})
			next <- bulkRead{i: i, name: want.Name, st: v.st, gen: want.Gen}
			if workers < bulkReadWorkers {
				workers++
				wg.Add(1)
				go func() {
					defer wg.Done()
					for r := range next {
						if s.tune.bulkRead != nil {
							s.tune.bulkRead(r.name)
						}
						s.lim.runner.bulkReads <- struct{}{}
						data, gen, e := s.readFile(d, r.name, r.st, 0, int(r.st.size), nil)
						<-s.lim.runner.bulkReads
						res := &results[r.i]
						switch {
						case e != OK || !sameGen(gen, r.gen):
							res.Outcome = BulkChanged
						case len(data) > bulkFileCap:
							res.Outcome = BulkTooLarge
						default:
							res.Gen, res.Data = gen, data
						}
						close(done[r.i])
					}
				}()
			}
		}
	}
	// The file a process waits on goes in a chunk of its own as soon as it is read: the daemon
	// answers the process on it, while the rest of the request still comes.
	waited := m.Flags&FlagPrefetch == 0 && len(results) > 1
	var chunk []BulkResult
	chunkBytes := 0
	for i := range results {
		if done[i] != nil {
			<-done[i]
		}
		res := results[i]
		if size := len(res.Name) + len(res.Data) + 64; chunkBytes+size > replyChunkBytes {
			emit(&ReplyBody{Bulk: chunk}, true)
			chunk, chunkBytes = nil, 0
		}
		chunk = append(chunk, res)
		chunkBytes += len(res.Name) + len(res.Data) + 64
		if waited && i == 0 {
			emit(&ReplyBody{Bulk: chunk}, true)
			chunk, chunkBytes = nil, 0
		}
	}
	emit(&ReplyBody{Bulk: chunk}, false)
}

// bulkRead is one file a BULKREAD decided to read: its place in the reply, and what the decision
// saw of it.
type bulkRead struct {
	i    int
	name string
	st   objStat
	gen  Generation
}
