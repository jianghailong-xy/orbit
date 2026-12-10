package mountfs

import (
	"bytes"
	"context"
	"crypto/sha256"
	"errors"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"
)

// Read-only, filtered `.git` view at the worktree root (plan §3.4).
//
// When the mounted worktree is a git checkout or linked worktree, the mount exposes a unified,
// strictly read-only `.git` directory at the root alone: this worktree's HEAD, index and state
// files, the shared objects and refs (without alternates or hooks), safe info files (including
// sparse-checkout), and a synthetic `config` containing only allowlisted read-only keys (no
// credentials, remote URLs, includes, hooks or program-running keys).
//
// Every write under `.git` is refused with EROFS on the runner. Nested `.git`, `.git` aliases,
// embedded bare repositories and denied paths keep their existing rules unchanged.

const (
	// Synthetic FileIDs for virtual entries in the `.git` view, using a dedicated high device
	// number so they never collide with real filesystem inodes.
	gitSynthDev       uint64 = 0x7f00000000000000
	gitSynthInoRoot   uint64 = 0x7f00000000000001
	gitSynthInoConfig uint64 = 0x7f00000000000002
	gitSynthInoInfo   uint64 = 0x7f00000000000003
	gitSynthInoRefs   uint64 = 0x7f00000000000004

	gitPointerMaxBytes = 8192
)

// Worktree-local regular files exposed directly under `.git/` when present in the worktree gitdir.
var gitWorktreeFiles = map[string]bool{
	"HEAD":                true,
	"index":               true,
	"ORIG_HEAD":           true,
	"MERGE_HEAD":          true,
	"MERGE_MSG":           true,
	"MERGE_MODE":          true,
	"CHERRY_PICK_HEAD":    true,
	"REVERT_HEAD":         true,
	"SQUASH_MSG":          true,
	"BISECT_START":        true,
	"BISECT_NAMES":        true,
	"BISECT_TERMS":        true,
	"BISECT_LOG":          true,
	"BISECT_ANCESTORS_OK": true,
	"BISECT_EXPECTED_REV": true,
}

// Shared regular files exposed directly under `.git/` when present in the common gitdir.
var gitCommonFiles = map[string]bool{
	"packed-refs": true,
	"shallow":     true,
}

// Worktree-local directories exposed under `.git/` when present in the worktree gitdir.
var gitWorktreeDirs = map[string]bool{
	"rebase-merge": true,
	"rebase-apply": true,
}

// Safe files exposed under `.git/info/`.
var gitInfoCommonFiles = map[string]bool{
	"exclude":    true,
	"attributes": true,
	"refs":       true,
	"grafts":     true,
}

// Ref namespaces that git stores per-worktree under `<gitdir>/refs/` rather than `<commondir>/refs/`.
var gitWorktreeRefDirs = map[string]bool{
	"bisect":    true,
	"worktree":  true,
	"rewritten": true,
}

type gitView struct {
	git     *root // this worktree's gitdir (HEAD, index, worktree state)
	common  *root // the shared commondir (objects, refs, packed-refs, config); may equal git
	started int64 // timestamp for synthetic directories

	cfgMu          sync.Mutex
	cfgLoaded      bool
	cfgCommonSig   fileSig
	cfgWorktreeSig fileSig
	cfgData        []byte
	cfgHash        [32]byte
	cfgStat        objStat
}

// openGitView inspects `<worktree>/.git` without following symlinks and without walking above the
// worktree root. It returns nil if the root is not a real git checkout or linked worktree, or if
// `.git` is explicitly excluded by the mount's exclude list.
func openGitView(r *root, pol *policy, now func() time.Time) *gitView {
	for _, pat := range pol.excludes {
		if pat.matches([]string{".git"}, true) {
			return nil
		}
	}
	rd, e := r.walk(nil)
	if e != OK {
		return nil
	}
	st, e := rd.stat(".git")
	if e != OK || st.foreign || st.reparse {
		rd.close()
		return nil
	}
	var gitPath, commonPath string
	switch st.typ {
	case ObjTypeDir:
		rd.close()
		gitPath = filepath.Join(r.final, ".git")
		commonPath = gitPath
	case ObjTypeFile:
		raw, ok := readSmallFile(rd, ".git", st, gitPointerMaxBytes)
		rd.close()
		if !ok {
			return nil
		}
		target, ok := parseGitdirFile(raw, r.final)
		if !ok {
			return nil
		}
		resolved, err := filepath.EvalSymlinks(target)
		if err != nil {
			return nil
		}
		gitPath = resolved
		commonPath = gitPath
		if cdRaw, err := os.ReadFile(filepath.Join(gitPath, "commondir")); err == nil && len(cdRaw) <= gitPointerMaxBytes {
			if cd := strings.TrimSpace(string(cdRaw)); cd != "" {
				if !filepath.IsAbs(cd) {
					cd = filepath.Join(gitPath, cd)
				}
				if resolvedCommon, err := filepath.EvalSymlinks(filepath.Clean(cd)); err == nil {
					commonPath = resolvedCommon
				} else {
					return nil
				}
			}
		}
	default:
		rd.close()
		return nil
	}

	gitRoot, err := openRoot(gitPath, now)
	if err != nil {
		return nil
	}
	if !hasGitFile(gitRoot, "HEAD") {
		gitRoot.close()
		return nil
	}
	var commonRoot *root
	if commonPath == gitPath {
		commonRoot = gitRoot
	} else {
		commonRoot, err = openRoot(commonPath, now)
		if err != nil {
			gitRoot.close()
			return nil
		}
	}
	if !hasGitDir(commonRoot, "objects") || !hasGitDir(commonRoot, "refs") {
		if commonRoot != gitRoot {
			commonRoot.close()
		}
		gitRoot.close()
		return nil
	}
	return &gitView{
		git:     gitRoot,
		common:  commonRoot,
		started: now().UnixNano(),
	}
}

func (gv *gitView) close() {
	if gv == nil {
		return
	}
	if gv.common != nil && gv.common != gv.git {
		gv.common.close()
	}
	if gv.git != nil {
		gv.git.close()
	}
}

func readSmallFile(d *dir, name string, st objStat, limit int64) ([]byte, bool) {
	if st.size == 0 || int64(st.size) > limit {
		return nil, false
	}
	f, e := d.openFile(name, st, false, false)
	if e != OK {
		return nil, false
	}
	defer f.Close()
	data, err := io.ReadAll(io.LimitReader(f, limit+1))
	if err != nil || int64(len(data)) > limit {
		return nil, false
	}
	return data, true
}

func parseGitdirFile(raw []byte, worktreeRoot string) (string, bool) {
	line := strings.TrimRight(string(raw), "\r\n")
	if strings.ContainsAny(line, "\r\n\x00") {
		return "", false
	}
	rest, ok := strings.CutPrefix(line, "gitdir:")
	if !ok {
		return "", false
	}
	target := strings.TrimSpace(rest)
	if target == "" {
		return "", false
	}
	if !filepath.IsAbs(target) {
		target = filepath.Join(worktreeRoot, target)
	}
	return filepath.Clean(target), true
}

func hasGitFile(r *root, name string) bool {
	d, e := r.walk(nil)
	if e != OK {
		return false
	}
	defer d.close()
	st, e := d.stat(name)
	return e == OK && !st.foreign && !st.reparse && st.typ == ObjTypeFile
}

func hasGitDir(r *root, name string) bool {
	d, e := r.walk(nil)
	if e != OK {
		return false
	}
	defer d.close()
	st, e := d.stat(name)
	return e == OK && !st.foreign && !st.reparse && st.typ == ObjTypeDir
}

func isSharedIndexName(name string) bool {
	rest, ok := strings.CutPrefix(name, "sharedindex.")
	if !ok || (len(rest) != 40 && len(rest) != 64) {
		return false
	}
	for i := 0; i < len(rest); i++ {
		c := rest[i]
		if !((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f')) {
			return false
		}
	}
	return true
}

func roStat(st objStat) objStat {
	st.foreign = false
	st.reparse = false
	if st.typ == ObjTypeDir {
		st.mode = (st.mode &^ 0o7777) | 0o555
		if st.nlink < 2 {
			st.nlink = 2
		}
	} else {
		st.mode = (st.mode &^ 0o7777) | 0o444
		st.nlink = 1
	}
	return st
}

func (gv *gitView) synthDirStat(ino uint64) objStat {
	return objStat{
		id:    FileID{Dev: gitSynthDev, Ino: ino},
		typ:   ObjTypeDir,
		mode:  0o040555,
		nlink: 2,
		mtime: gv.started,
		atime: gv.started,
		ctime: gv.started,
	}
}

func (gv *gitView) rootView() view {
	return view{kind: viewServed, st: gv.synthDirStat(gitSynthInoRoot)}
}

// isGitPath reports whether comps addresses the root `.git` view itself or any path beneath it.
// Only the exact name `".git"` at depth 0 matches; aliases (`.GIT`, `.git.`, `GIT~1`) and nested
// `a/.git` stay hidden under §3.4's normal rules.
func (s *Server) isGitPath(comps Path) bool {
	return s.gitView != nil && len(comps) > 0 && comps[0] == ".git"
}

// gitObject describes one resolved entry inside the virtual `.git` view.
type gitObject struct {
	st        objStat
	backing   *root // nil for synthetic entries (.git, .git/config, .git/info, merged .git/refs)
	backComps Path  // path within backing root
	synthCfg  []byte
}

func (gv *gitView) resolve(comps Path) (gitObject, Errno) {
	if len(comps) == 0 || comps[0] != ".git" {
		return gitObject{}, ENOENT
	}
	sub := comps[1:]
	if len(sub) == 0 {
		return gitObject{st: gv.synthDirStat(gitSynthInoRoot)}, OK
	}
	switch sub[0] {
	case "config":
		if len(sub) != 1 {
			return gitObject{}, ENOENT
		}
		data, st, e := gv.filteredConfig()
		if e != OK {
			return gitObject{}, e
		}
		return gitObject{st: st, synthCfg: data}, OK

	case "info":
		if len(sub) == 1 {
			return gitObject{st: gv.synthDirStat(gitSynthInoInfo)}, OK
		}
		if len(sub) != 2 {
			return gitObject{}, ENOENT
		}
		name := sub[1]
		if name == "sparse-checkout" {
			if obj, e := gv.statBackingFile(gv.git, Path{"info", name}); e == OK {
				return obj, OK
			}
			if gv.common != gv.git {
				return gv.statBackingFile(gv.common, Path{"info", name})
			}
			return gitObject{}, ENOENT
		}
		if gitInfoCommonFiles[name] {
			return gv.statBackingFile(gv.common, Path{"info", name})
		}
		return gitObject{}, ENOENT

	case "objects":
		if gitBlockedObjectsPath(sub) {
			return gitObject{}, ENOENT
		}
		return gv.statBackingEntry(gv.common, sub)

	case "refs":
		if gitHasLockComponent(sub) {
			return gitObject{}, ENOENT
		}
		if gv.git == gv.common {
			return gv.statBackingEntry(gv.common, sub)
		}
		if len(sub) == 1 {
			return gitObject{st: gv.synthDirStat(gitSynthInoRefs)}, OK
		}
		first, second := gv.common, gv.git
		if gitWorktreeRefDirs[sub[1]] {
			first, second = gv.git, gv.common
		}
		if obj, e := gv.statBackingEntry(first, sub); e == OK {
			return obj, OK
		}
		return gv.statBackingEntry(second, sub)

	case "reftable":
		if gitHasLockComponent(sub) {
			return gitObject{}, ENOENT
		}
		return gv.statBackingEntry(gv.common, sub)

	case "rebase-merge", "rebase-apply":
		if gitHasLockComponent(sub) {
			return gitObject{}, ENOENT
		}
		return gv.statBackingEntry(gv.git, sub)
	}

	if len(sub) != 1 {
		return gitObject{}, ENOENT
	}
	name := sub[0]
	if gitWorktreeFiles[name] || isSharedIndexName(name) {
		return gv.statBackingFile(gv.git, Path{name})
	}
	if gitCommonFiles[name] {
		return gv.statBackingFile(gv.common, Path{name})
	}
	return gitObject{}, ENOENT
}

func gitHasLockComponent(sub Path) bool {
	for _, c := range sub {
		if strings.HasSuffix(c, ".lock") {
			return true
		}
	}
	return false
}

func gitBlockedObjectsPath(sub Path) bool {
	if gitHasLockComponent(sub) {
		return true
	}
	if len(sub) >= 3 && sub[1] == "info" && (sub[2] == "alternates" || sub[2] == "http-alternates") {
		return true
	}
	return false
}

func (gv *gitView) statBackingFile(r *root, comps Path) (gitObject, Errno) {
	obj, e := gv.statBackingEntry(r, comps)
	if e != OK {
		return gitObject{}, e
	}
	if obj.st.typ != ObjTypeFile {
		return gitObject{}, ENOENT
	}
	return obj, OK
}

func (gv *gitView) statBackingEntry(r *root, comps Path) (gitObject, Errno) {
	if e := checkCaps(pathLen(r.final), r.maxFullPath(), comps); e != OK {
		return gitObject{}, e
	}
	d, e := r.walk(comps[:len(comps)-1])
	if e != OK {
		return gitObject{}, e
	}
	defer d.close()
	name := comps[len(comps)-1]
	st, e := d.stat(name)
	if e != OK {
		return gitObject{}, e
	}
	if st.foreign || st.reparse || (st.typ != ObjTypeFile && st.typ != ObjTypeDir) {
		return gitObject{}, ENOENT
	}
	if st.typ == ObjTypeDir {
		if repo, fold := d.childVerdict(name, st); repo || fold {
			return gitObject{}, ENOENT
		}
	}
	return gitObject{st: roStat(st), backing: r, backComps: comps}, OK
}

type gitListed struct {
	name string
	st   objStat
}

func (gv *gitView) listBackingDir(r *root, sub Path, limit int, filter func(name string) bool) ([]gitListed, int, Errno) {
	if e := checkCaps(pathLen(r.final), r.maxFullPath(), sub); e != OK {
		return nil, 1, e
	}
	d, e := r.walk(sub)
	if e != OK {
		return nil, 1, e
	}
	defer d.close()
	names, e := d.names(limit)
	visited := len(names) + 1
	if e == EFBIG {
		return nil, limit + 1, EFBIG
	}
	if e != OK {
		return nil, visited, e
	}
	out := make([]gitListed, 0, len(names))
	for _, name := range names {
		if filter != nil && !filter(name) {
			continue
		}
		st, e := d.stat(name)
		if e != OK || st.foreign || st.reparse || (st.typ != ObjTypeFile && st.typ != ObjTypeDir) {
			continue
		}
		if st.typ == ObjTypeDir {
			if repo, fold := d.childVerdict(name, st); repo || fold {
				continue
			}
		}
		out = append(out, gitListed{name: name, st: roStat(st)})
	}
	return out, visited, OK
}

func (gv *gitView) list(comps Path, limit int) ([]gitListed, int, Errno) {
	sub := comps[1:]
	if len(sub) == 0 {
		seen := map[string]objStat{}
		if _, st, e := gv.filteredConfig(); e == OK {
			seen["config"] = st
		}
		seen["info"] = gv.synthDirStat(gitSynthInoInfo)
		// Allowlisted worktree files and directories from gv.git.
		visited := 2
		if d, e := gv.git.walk(nil); e == OK {
			names, ne := d.names(limit)
			visited += len(names) + 1
			if ne == OK {
				for _, name := range names {
					wantFile := gitWorktreeFiles[name] || isSharedIndexName(name)
					wantDir := gitWorktreeDirs[name]
					if !wantFile && !wantDir {
						continue
					}
					st, se := d.stat(name)
					if se != OK || st.foreign || st.reparse {
						continue
					}
					if wantFile && st.typ == ObjTypeFile {
						seen[name] = roStat(st)
					} else if wantDir && st.typ == ObjTypeDir {
						if repo, fold := d.childVerdict(name, st); !repo && !fold {
							seen[name] = roStat(st)
						}
					}
				}
			}
			d.close()
		}
		// Allowlisted shared files and directories from gv.common.
		if d, e := gv.common.walk(nil); e == OK {
			names, ne := d.names(limit)
			visited += len(names) + 1
			if ne == OK {
				for _, name := range names {
					switch {
					case gitCommonFiles[name]:
						if st, se := d.stat(name); se == OK && !st.foreign && !st.reparse && st.typ == ObjTypeFile {
							seen[name] = roStat(st)
						}
					case name == "objects" || name == "reftable":
						if st, se := d.stat(name); se == OK && !st.foreign && !st.reparse && st.typ == ObjTypeDir {
							if repo, fold := d.childVerdict(name, st); !repo && !fold {
								seen[name] = roStat(st)
							}
						}
					case name == "refs":
						if gv.git != gv.common {
							seen["refs"] = gv.synthDirStat(gitSynthInoRefs)
						} else if st, se := d.stat(name); se == OK && !st.foreign && !st.reparse && st.typ == ObjTypeDir {
							seen["refs"] = roStat(st)
						}
					}
				}
			}
			d.close()
		}
		return sortedGitListed(seen), visited, OK
	}

	switch sub[0] {
	case "info":
		if len(sub) != 1 {
			return nil, 1, ENOTDIR
		}
		seen := map[string]objStat{}
		if obj, e := gv.resolve(Path{".git", "info", "sparse-checkout"}); e == OK {
			seen["sparse-checkout"] = obj.st
		}
		for name := range gitInfoCommonFiles {
			if obj, e := gv.statBackingFile(gv.common, Path{"info", name}); e == OK {
				seen[name] = obj.st
			}
		}
		return sortedGitListed(seen), len(seen) + 1, OK

	case "objects":
		filter := func(name string) bool {
			if strings.HasSuffix(name, ".lock") {
				return false
			}
			if len(sub) == 2 && sub[1] == "info" && (name == "alternates" || name == "http-alternates") {
				return false
			}
			return true
		}
		return gv.listBackingDir(gv.common, sub, limit, filter)

	case "refs":
		noLock := func(name string) bool { return !strings.HasSuffix(name, ".lock") }
		if gv.git == gv.common {
			return gv.listBackingDir(gv.common, sub, limit, noLock)
		}
		if len(sub) == 1 {
			seen := map[string]objStat{}
			commonList, v1, e1 := gv.listBackingDir(gv.common, sub, limit, noLock)
			if e1 == OK {
				for _, item := range commonList {
					seen[item.name] = item.st
				}
			}
			wtList, v2, e2 := gv.listBackingDir(gv.git, sub, limit, noLock)
			if e2 == OK {
				for _, item := range wtList {
					if gitWorktreeRefDirs[item.name] || seen[item.name].typ == 0 {
						seen[item.name] = item.st
					}
				}
			}
			if e1 != OK && e2 != OK {
				return nil, v1 + v2, e1
			}
			return sortedGitListed(seen), v1 + v2, OK
		}
		first, second := gv.common, gv.git
		if gitWorktreeRefDirs[sub[1]] {
			first, second = gv.git, gv.common
		}
		if list, v, e := gv.listBackingDir(first, sub, limit, noLock); e == OK {
			return list, v, OK
		}
		return gv.listBackingDir(second, sub, limit, noLock)

	case "reftable":
		noLock := func(name string) bool { return !strings.HasSuffix(name, ".lock") }
		return gv.listBackingDir(gv.common, sub, limit, noLock)

	case "rebase-merge", "rebase-apply":
		noLock := func(name string) bool { return !strings.HasSuffix(name, ".lock") }
		return gv.listBackingDir(gv.git, sub, limit, noLock)
	}
	return nil, 1, ENOENT
}

func sortedGitListed(m map[string]objStat) []gitListed {
	names := make([]string, 0, len(m))
	for n := range m {
		names = append(names, n)
	}
	sort.Strings(names)
	out := make([]gitListed, len(names))
	for i, n := range names {
		out[i] = gitListed{name: n, st: m[n]}
	}
	return out
}

func (s *Server) readGitObject(obj gitObject, off int64, size int) ([]byte, Generation, Errno) {
	if obj.backing == nil {
		// Synthetic file (`.git/config`).
		data := obj.synthCfg
		if off < 0 || off >= int64(len(data)) {
			return nil, s.genOf(obj.st), OK
		}
		end := min(off+int64(size), int64(len(data)))
		return append([]byte(nil), data[off:end]...), s.genOf(obj.st), OK
	}
	d, e := obj.backing.walk(obj.backComps[:len(obj.backComps)-1])
	if e != OK {
		return nil, Generation{}, e
	}
	defer d.close()
	name := obj.backComps[len(obj.backComps)-1]
	// Re-stat to get the unmodified raw objStat for openFile's identity verification.
	raw, e := d.stat(name)
	if e != OK || raw.foreign || raw.reparse || raw.typ != ObjTypeFile || raw.id != obj.st.id {
		return nil, Generation{}, ENOENT
	}
	return s.readFile(d, name, raw, off, size, nil)
}

// ---- Server handlers for `.git` read operations ----

func (s *Server) gitLookup(parent Path, name string) *ReplyBody {
	comps := childPath(parent, name)
	if e := checkCaps(pathLen(s.root.final), s.root.maxFullPath(), comps); e != OK {
		return fail(e)
	}
	obj, e := s.gitView.resolve(comps)
	if e != OK {
		return fail(e)
	}
	ent := s.entryOf(name, view{kind: viewServed, st: obj.st})
	return &ReplyBody{Entry: &ent}
}

func (s *Server) gitGetattr(p Path, want FileID) *ReplyBody {
	if e := checkCaps(pathLen(s.root.final), s.root.maxFullPath(), p); e != OK {
		return fail(e)
	}
	obj, e := s.gitView.resolve(p)
	if e != OK {
		return fail(e)
	}
	v := view{kind: viewServed, st: obj.st}
	if want != (FileID{}) && obj.st.id != want {
		return s.stale(v)
	}
	a, g := attrsOf(obj.st), s.genOf(obj.st)
	return &ReplyBody{Attrs: &a, Gen: &g}
}

func (s *Server) gitReadlink(p Path, want FileID) *ReplyBody {
	if e := checkCaps(pathLen(s.root.final), s.root.maxFullPath(), p); e != OK {
		return fail(e)
	}
	obj, e := s.gitView.resolve(p)
	if e != OK {
		return fail(e)
	}
	if want != (FileID{}) && obj.st.id != want {
		return fail(ESTALE)
	}
	return fail(EINVAL) // no symlinks exist in the filtered .git view
}

func (s *Server) gitOpen(b *RequestBody) *ReplyBody {
	if b.OpenTruncate {
		return fail(EROFS)
	}
	if e := checkCaps(pathLen(s.root.final), s.root.maxFullPath(), b.Path); e != OK {
		return fail(e)
	}
	obj, e := s.gitView.resolve(b.Path)
	if e != OK {
		return fail(e)
	}
	v := view{kind: viewServed, st: obj.st}
	if b.ID != (FileID{}) && obj.st.id != b.ID {
		return s.stale(v)
	}
	if e := notFile(v); e != OK {
		return fail(e)
	}
	a, g := attrsOf(obj.st), s.genOf(obj.st)
	return &ReplyBody{Attrs: &a, Gen: &g}
}

func (s *Server) gitRead(b *RequestBody) *ReplyBody {
	if e := checkCaps(pathLen(s.root.final), s.root.maxFullPath(), b.Path); e != OK {
		return fail(e)
	}
	obj, e := s.gitView.resolve(b.Path)
	if e != OK {
		return fail(e)
	}
	v := view{kind: viewServed, st: obj.st}
	if b.ID != (FileID{}) && obj.st.id != b.ID {
		return s.stale(v)
	}
	if e := notFile(v); e != OK {
		return fail(e)
	}
	data, gen, e := s.readGitObject(obj, int64(b.Offset), int(b.Size))
	if e != OK {
		return fail(e)
	}
	return &ReplyBody{Gen: &gen, Data: data}
}

func (s *Server) gitFsync(b *RequestBody, ofDir bool) *ReplyBody {
	if e := checkCaps(pathLen(s.root.final), s.root.maxFullPath(), b.Path); e != OK {
		return fail(e)
	}
	obj, e := s.gitView.resolve(b.Path)
	if e != OK {
		return fail(e)
	}
	if b.ID != (FileID{}) && obj.st.id != b.ID {
		return fail(ESTALE)
	}
	if ofDir {
		if obj.st.typ != ObjTypeDir {
			return fail(ENOTDIR)
		}
		return fail(OK)
	}
	if obj.st.typ != ObjTypeFile {
		return fail(EISDIR)
	}
	return fail(OK)
}

func (s *Server) gitListdir(ctx context.Context, epoch uint64, m *Message, b *RequestBody) {
	if e := checkCaps(pathLen(s.root.final), s.root.maxFullPath(), b.Path); e != OK {
		s.reply(epoch, m, fail(e), false)
		return
	}
	obj, e := s.gitView.resolve(b.Path)
	if e != OK {
		s.reply(epoch, m, fail(e), false)
		return
	}
	if b.ID != (FileID{}) && obj.st.id != b.ID {
		s.reply(epoch, m, fail(ESTALE), false)
		return
	}
	if obj.st.typ != ObjTypeDir {
		s.reply(epoch, m, fail(ENOTDIR), false)
		return
	}
	items, visited, e := s.gitView.list(b.Path, s.tune.listingCap)
	if s.lim.walked(ctx, visited) != nil {
		return
	}
	if e != OK {
		s.reply(epoch, m, fail(e), false)
		return
	}
	var entries []Entry
	size := 0
	for _, it := range items {
		ent := s.entryOf(it.name, view{kind: viewServed, st: it.st})
		if entSize := 100 + len(ent.Name); size+entSize > replyChunkBytes {
			s.reply(epoch, m, &ReplyBody{Entries: entries}, true)
			entries, size = nil, 0
		}
		entries = append(entries, ent)
		size += 100 + len(ent.Name)
	}
	s.reply(epoch, m, &ReplyBody{Entries: entries}, false)
}

func (s *Server) gitBulkread(ctx context.Context, m *Message, emit func(*ReplyBody, bool)) {
	b := m.Body.(*RequestBody)
	if e := checkCaps(pathLen(s.root.final), s.root.maxFullPath(), b.Path); e != OK {
		emit(fail(e), false)
		return
	}
	dirObj, e := s.gitView.resolve(b.Path)
	if e != OK {
		emit(fail(e), false)
		return
	}
	if dirObj.st.typ != ObjTypeDir {
		emit(fail(ENOTDIR), false)
		return
	}
	var chunk []BulkResult
	chunkBytes, total := 0, 0
	for i, want := range b.Names {
		res := BulkResult{Name: want.Name}
		waited := i == 0 && m.Flags&FlagPrefetch == 0
		haveToken := waited || s.lim.prefetch.try(1)
		var obj gitObject
		var oe Errno
		if haveToken {
			cp := childPath(b.Path, want.Name)
			if oe = checkCaps(pathLen(s.root.final), s.root.maxFullPath(), cp); oe == OK {
				obj, oe = s.gitView.resolve(cp)
			}
		}
		switch {
		case !haveToken:
			res.Outcome = BulkPrefetchEmpty
		case oe != OK:
			res.Outcome = BulkChanged
		case obj.st.typ != ObjTypeFile:
			res.Outcome = BulkNotServedFile
		case !sameGen(s.genOf(obj.st), want.Gen):
			res.Outcome = BulkChanged
		case obj.st.size > bulkFileCap:
			res.Outcome = BulkTooLarge
		case total+int(obj.st.size) > bulkTotalCap:
			res.Outcome = BulkPrefetchEmpty
		case !waited && !s.lim.tryRead(int(obj.st.size)):
			res.Outcome = BulkPrefetchEmpty
		default:
			if waited && s.lim.read(ctx, int(obj.st.size)) != nil {
				return
			}
			data, gen, re := s.readGitObject(obj, 0, int(obj.st.size))
			switch {
			case re != OK || !sameGen(gen, want.Gen):
				res.Outcome = BulkChanged
			case len(data) > bulkFileCap:
				res.Outcome = BulkTooLarge
			default:
				res.Gen, res.Data = gen, data
				total += len(data)
			}
		}
		if size := len(res.Name) + len(res.Data) + 64; chunkBytes+size > replyChunkBytes {
			emit(&ReplyBody{Bulk: chunk}, true)
			chunk, chunkBytes = nil, 0
		}
		chunk = append(chunk, res)
		chunkBytes += len(res.Name) + len(res.Data) + 64
	}
	emit(&ReplyBody{Bulk: chunk}, false)
}

// ---- Filtered `.git/config` synthesis ----

type gitCfgEntry struct {
	section    string
	subsection string
	variable   string
	value      string
	hasValue   bool
}

// filteredConfig produces the read-only `.git/config` served to the sandbox by reading only the
// repository's own `config` and (for a linked worktree) `config.worktree` with includes disabled,
// keeping only safe read-only keys from the allowlist below, and caching the result by fileSig.
func (gv *gitView) filteredConfig() ([]byte, objStat, Errno) {
	gv.cfgMu.Lock()
	defer gv.cfgMu.Unlock()

	commonPath := filepath.Join(gv.common.final, "config")
	sigCommon := sigOf(commonPath)
	var worktreePath string
	var sigWorktree fileSig
	if gv.git != gv.common {
		worktreePath = filepath.Join(gv.git.final, "config.worktree")
		sigWorktree = sigOf(worktreePath)
	}
	if gv.cfgLoaded && sigCommon.same(gv.cfgCommonSig) && sigWorktree.same(gv.cfgWorktreeSig) {
		return gv.cfgData, gv.cfgStat, OK
	}

	var entries []gitCfgEntry
	if sigCommon.info != nil {
		list, err := readGitConfigFile(commonPath)
		if err != nil {
			return nil, objStat{}, EIO
		}
		entries = append(entries, list...)
	}
	if worktreePath != "" && sigWorktree.info != nil {
		list, err := readGitConfigFile(worktreePath)
		if err != nil {
			return nil, objStat{}, EIO
		}
		entries = append(entries, list...)
	}

	data := renderFilteredGitConfig(entries)
	hash := sha256.Sum256(data)

	mtime := gv.started
	if sigCommon.info != nil {
		if t := sigCommon.info.ModTime().UnixNano(); t > mtime {
			mtime = t
		}
	}
	if sigWorktree.info != nil {
		if t := sigWorktree.info.ModTime().UnixNano(); t > mtime {
			mtime = t
		}
	}
	ctime := mtime
	if gv.cfgLoaded && hash != gv.cfgHash && ctime <= gv.cfgStat.ctime {
		ctime = gv.cfgStat.ctime + 1
	}

	gv.cfgCommonSig = sigCommon
	gv.cfgWorktreeSig = sigWorktree
	gv.cfgData = data
	gv.cfgHash = hash
	gv.cfgStat = objStat{
		id:    FileID{Dev: gitSynthDev, Ino: gitSynthInoConfig},
		typ:   ObjTypeFile,
		mode:  0o100444,
		nlink: 1,
		size:  uint64(len(data)),
		mtime: mtime,
		atime: mtime,
		ctime: ctime,
	}
	gv.cfgLoaded = true
	return gv.cfgData, gv.cfgStat, OK
}

func readGitConfigFile(path string) ([]gitCfgEntry, error) {
	cmd := exec.Command("git", "config", "--file", path, "--no-includes", "--list", "-z")
	cmd.Dir = filepath.Dir(path)
	cmd.Env = cleanGitConfigEnv(os.Environ())
	out, err := cmd.Output()
	if err != nil {
		var exitErr *exec.ExitError
		if errors.As(err, &exitErr) && exitErr.ExitCode() == 1 && len(out) == 0 {
			return nil, nil
		}
		return nil, err
	}
	return parseGitConfigListZ(out), nil
}

func cleanGitConfigEnv(env []string) []string {
	out := make([]string, 0, len(env)+2)
	for _, kv := range env {
		k, _, _ := strings.Cut(kv, "=")
		if strings.HasPrefix(strings.ToUpper(k), "GIT_") {
			continue
		}
		out = append(out, kv)
	}
	return append(out, "GIT_CONFIG_NOSYSTEM=1", "GIT_CONFIG_GLOBAL=/dev/null")
}

func parseGitConfigListZ(raw []byte) []gitCfgEntry {
	var out []gitCfgEntry
	for _, rec := range bytes.Split(raw, []byte{0}) {
		if len(rec) == 0 {
			continue
		}
		key, val, hasVal := strings.Cut(string(rec), "\n")
		first, last := strings.IndexByte(key, '.'), strings.LastIndexByte(key, '.')
		if first <= 0 || last >= len(key)-1 {
			continue
		}
		section := strings.ToLower(key[:first])
		variable := strings.ToLower(key[last+1:])
		var subsection string
		if first != last {
			subsection = key[first+1 : last]
		}
		if strings.ContainsAny(subsection, "\r\n\x00") || strings.ContainsRune(val, 0) {
			continue
		}
		if !allowedSandboxGitConfigKey(section, subsection, variable) {
			continue
		}
		out = append(out, gitCfgEntry{
			section:    section,
			subsection: subsection,
			variable:   variable,
			value:      val,
			hasValue:   hasVal,
		})
	}
	return out
}

// allowedSandboxGitConfigKey is a strict allowlist of read-only repository configuration keys.
// Every credential key (credential.*, http.*, https.*, url.*, remote.*.url, remote.*.pushurl,
// sendemail.*, imap.*), every include (include.*, includeIf.*), and every program-running key
// (core.hooksPath, core.fsmonitor, core.sshCommand, core.editor, core.pager, core.askPass,
// sequence.editor, gpg.*, diff.external, diff.*.command, diff.*.textconv, merge.*.driver,
// filter.*, alias.*, pager.*, difftool.*, mergetool.*, etc.) is excluded by construction.
func allowedSandboxGitConfigKey(section, subsection, variable string) bool {
	hasSub := subsection != ""
	switch section {
	case "core":
		if hasSub {
			return false
		}
		switch variable {
		case "repositoryformatversion", "filemode", "ignorecase", "precomposeunicode",
			"symlinks", "autocrlf", "eol", "safecrlf", "quotepath", "longpaths",
			"sparsecheckout", "sparsecheckoutcone", "abbrev", "logallrefupdates",
			"hidedotfiles", "protecthfs", "protectntfs", "splitindex":
			return true
		}
	case "extensions":
		if hasSub {
			return false
		}
		switch variable {
		case "objectformat", "refstorage", "preciousobjects", "noop":
			return true
		}
	case "branch":
		if !hasSub {
			return false
		}
		switch variable {
		case "remote", "merge", "description", "rebase":
			return true
		}
	case "remote":
		if !hasSub {
			return false
		}
		return variable == "fetch"
	case "diff":
		if hasSub {
			return false
		}
		switch variable {
		case "algorithm", "renames", "renamelimit", "mnemonicprefix", "noprefix",
			"context", "interhunkcontext", "submodule", "ignoresubmodules",
			"statgraphwidth", "wserrorhighlight", "colormoved", "colormovedws":
			return true
		}
	case "status":
		if hasSub {
			return false
		}
		switch variable {
		case "showuntrackedfiles", "submodulesummary", "relativepaths", "short",
			"branch", "aheadbehind", "renames", "renamelimit":
			return true
		}
	case "log":
		if hasSub {
			return false
		}
		switch variable {
		case "date", "decorate", "abbrevcommit", "follow", "mailmap":
			return true
		}
	case "format":
		return !hasSub && variable == "pretty"
	case "i18n":
		return !hasSub && (variable == "commitencoding" || variable == "logoutputencoding")
	case "submodule":
		return hasSub && variable == "ignore"
	}
	return false
}

// renderFilteredGitConfig always sets core.checkStat=minimal and core.trustctime=false (the
// repository's own values are dropped by the allowlist). The index's stat data was recorded on the
// runner, with the runner's owner; the mount presents every file as owned by root (the protocol
// carries no owner), and the sandbox cannot rewrite the index. Under a runner that is not root
// (Orbit Cloud runs as uid 10001), the default checks see every tracked file as changed and re-hash
// it through the mount: 110-230 s and about 1 GB a `git status` there (2026-12-10). Minimal
// compares only whole-second mtime and size, which the mount reports exactly.
func renderFilteredGitConfig(entries []gitCfgEntry) []byte {
	var b strings.Builder
	b.WriteString("[core]\n\tbare = false\n\tcheckstat = minimal\n\ttrustctime = false\n")
	curSection := "core"
	curSub := ""
	for _, e := range entries {
		if e.section != curSection || e.subsection != curSub {
			if e.subsection == "" {
				b.WriteByte('[')
				b.WriteString(e.section)
				b.WriteString("]\n")
			} else {
				b.WriteByte('[')
				b.WriteString(e.section)
				b.WriteString(` "`)
				writeGitEscaped(&b, e.subsection, false)
				b.WriteString("\"]\n")
			}
			curSection, curSub = e.section, e.subsection
		}
		b.WriteByte('\t')
		b.WriteString(e.variable)
		if !e.hasValue {
			b.WriteString(" = true\n")
			continue
		}
		b.WriteString(` = "`)
		writeGitEscaped(&b, e.value, true)
		b.WriteString("\"\n")
	}
	return []byte(b.String())
}

func writeGitEscaped(b *strings.Builder, s string, escapeControl bool) {
	for i := 0; i < len(s); i++ {
		switch s[i] {
		case '\\':
			b.WriteString(`\\`)
		case '"':
			b.WriteString(`\"`)
		case '\n':
			if escapeControl {
				b.WriteString(`\n`)
			}
		case '\t':
			if escapeControl {
				b.WriteString(`\t`)
			} else {
				b.WriteByte('\t')
			}
		case '\b':
			if escapeControl {
				b.WriteString(`\b`)
			}
		default:
			b.WriteByte(s[i])
		}
	}
}
