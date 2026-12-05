//go:build linux

package mountfs

import (
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"golang.org/x/sys/unix"
)

func mkdir(t *testing.T, root, path string) {
	t.Helper()
	mustOK(t, os.MkdirAll(filepath.Join(root, path), 0755))
}
func symlink(t *testing.T, root, path, target string) {
	t.Helper()
	mustOK(t, os.Symlink(target, filepath.Join(root, path)))
}
func gitIn(t *testing.T, root string, args ...string) {
	t.Helper()
	cmd := exec.Command("git", args...)
	cmd.Dir = root
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("git: %s: %v", out, err)
	}
}

type visibilityCase struct{ row, name, kind string }

var visibilityCases = []visibilityCase{
	{"E1", ".git", "hidden"}, {"E2", "nested/.git", "hidden"}, {"E3", "nested/.git/config", "below"},
	{"E5", "bare", "repo"}, {"E5", "bare/HEAD", "below"}, {"E8", ".GiT", "hidden"}, {"E9", ".git. ", "hidden"}, {"E10", "GI7EBA~1", "hidden"}, {"E10", "GIT~1", "hidden"},
	{"E11", ".git::$INDEX_ALLOCATION", "hidden"}, {"E11", "a:b", "file"}, {"E12", "nul.txt", "file"}, {"E13", ".g\u200cit", "hidden"},
	{"E14", "é", "file"}, {"E14", "e\u0301", "absent"}, {"E15", "..namedfork", "hidden"}, {"E16", "link/member", "throughLink"},
	{"E17", "link", "link"}, {"E20", "git-link", "link"}, {"E20", "existing", "outsideLink"}, {"E22", "replaced/member", "throughLink"},
	{"E23", "junction", "absent"}, {"E24", "placeholder", "absent"}, {"E25", "hard", "file"}, {"E29", "pipe", "refused"},
	{"E31", "CLAUDE.md", "file"}, {"E31", "lefthook.yml", "file"}, {"E31", ".lefthook.yml", "file"},
	{"E31", "lefthook-local.yml", "file"}, {"E31", ".pre-commit-config.yaml", "file"}, {"E31", ".overcommit.yml", "file"}, {"E34", "desktop.ini", "file"}, {"exclude", "OMIT", "hidden"}, {"local", "cache", "hidden"},
}

func visibleFixture(t *testing.T, root string) {
	mkdir(t, root, ".git")
	mkdir(t, root, "nested/.git")
	put(t, root, "nested/.git/config", "inside")
	mkdir(t, root, "bare/objects")
	mkdir(t, root, "bare/refs")
	put(t, root, "bare/HEAD", "ref: refs/heads/main")
	mkdir(t, root, "target")
	put(t, root, "target/member", "inside")
	symlink(t, root, "link", "target")
	symlink(t, root, "git-link", ".git")
	symlink(t, root, "existing", "/absent-test-target")
	mkdir(t, root, "replaced")
	mustOK(t, os.Rename(filepath.Join(root, "replaced"), filepath.Join(root, "old")))
	symlink(t, root, "replaced", "target")
	for _, c := range visibilityCases {
		switch c.kind {
		case "file", "hidden":
			if c.name != "nested/.git" && c.name != ".git" {
				put(t, root, c.name, "fixture")
			}
		case "refused":
			mustOK(t, unix.Mkfifo(filepath.Join(root, c.name), 0600))
		}
	}
	mustOK(t, os.Link(filepath.Join(root, "hard"), filepath.Join(t.TempDir(), "outside-link")))
}
func treeEntries(entries []PathEntry) map[string]PathEntry {
	out := map[string]PathEntry{}
	for _, e := range entries {
		out[keyOf(e.Path)] = e
	}
	return out
}
func changes(events []*Message) map[string]ChangeItem {
	out := map[string]ChangeItem{}
	for _, m := range events {
		if b, ok := m.Body.(*ChangeBody); ok {
			for _, v := range b.Changes {
				out[keyOf(v.Path)] = v
			}
		}
	}
	return out
}
func wantShown(c visibilityCase) bool {
	return c.kind == "file" || c.kind == "link" || c.kind == "outsideLink" || c.kind == "refused"
}
func checkEntry(t *testing.T, c visibilityCase, seen bool, kind int, errno uint32) {
	t.Helper()
	if seen != wantShown(c) {
		t.Fatalf("%s %s seen %v", c.row, c.name, seen)
	}
	if !seen {
		return
	}
	if c.kind == "refused" {
		if kind != EntryRefused || errno != uint32(EACCES) {
			t.Fatalf("refused entry: kind %d errno %d", kind, errno)
		}
	} else if kind != EntryServed {
		t.Fatalf("entry kind %d", kind)
	}
}
func TestMountEscapeTable(t *testing.T) {
	root := t.TempDir()
	visibleFixture(t, root)
	d := daemon(t, Config{Root: root, Excludes: []string{"omit"}, Locals: []string{"cache", "added/cache"}})
	tree := treeEntries(d.ask(OpTree, RequestBody{}, OK).Tree)
	// Install a whole subtree after TREE so inotify has to discover children it did not watch.
	staged := t.TempDir()
	visibleFixture(t, staged)
	mustOK(t, os.Rename(staged, filepath.Join(root, "added")))
	d.ping()
	live := changes(d.events)
	for _, c := range visibilityCases {
		t.Run(c.row+"/"+c.name, func(t *testing.T) {
			pe, ok := tree[c.name]
			checkEntry(t, c, ok, pe.Kind, pe.Errno)
			ce, ok := live["added/"+c.name]
			checkEntry(t, c, ok, ce.Kind, ce.Errno)
			p := splitKey(c.name)
			par, name := p[:len(p)-1], p[len(p)-1]
			errno := ENOENT
			if c.kind == "throughLink" {
				errno = ELOOP
			}
			if !wantShown(c) {
				d.ask(OpLookup, RequestBody{Parent: par, Name: name}, errno)
				d.ask(OpGetattr, RequestBody{Path: p}, errno)
				d.ask(OpRead, RequestBody{Path: p, Size: 32}, errno)
				if c.kind == "below" || c.kind == "throughLink" {
					d.ask(OpBulkread, RequestBody{Path: par, Names: []BulkName{{Name: name}}}, errno)
					d.ask(OpListdir, RequestBody{Path: par}, errno)
					return
				}
			}
			entries := d.ask(OpListdir, RequestBody{Path: par}, OK).Entries
			i := slices.IndexFunc(entries, func(e Entry) bool { return e.Name == name })
			var ent Entry
			if i >= 0 {
				ent = entries[i]
			}
			checkEntry(t, c, i >= 0, ent.Kind, ent.Errno)
			var gen Generation
			if wantShown(c) {
				e := d.ask(OpLookup, RequestBody{Parent: par, Name: name}, OK).Entry
				checkEntry(t, c, true, e.Kind, e.Errno)
				gen = e.Gen
				switch c.kind {
				case "refused":
					d.ask(OpGetattr, RequestBody{Path: p}, EACCES)
					d.ask(OpRead, RequestBody{Path: p, Size: 32}, EACCES)
				case "link", "outsideLink":
					d.ask(OpGetattr, RequestBody{Path: p}, OK)
					d.ask(OpRead, RequestBody{Path: p, Size: 32}, ELOOP)
					if d.ask(OpReadlink, RequestBody{Path: p}, OK).Target != pe.Target {
						t.Fatal("readlink changed target")
					}
				default:
					d.ask(OpGetattr, RequestBody{Path: p}, OK)
					if string(d.ask(OpRead, RequestBody{Path: p, Size: 32}, OK).Data) != "fixture" {
						t.Fatal("read lost fixture")
					}
				}
			}
			bulk := d.ask(OpBulkread, RequestBody{Path: par, Names: []BulkName{{name, gen}}}, OK).Bulk
			if len(bulk) != 1 || (bulk[0].Outcome == BulkServed) != (c.kind == "file") || (len(bulk[0].Data) > 0) != (c.kind == "file") {
				t.Errorf("bulk: %+v", bulk)
			}
		})
	}
	for _, rescan := range []bool{true, false} {
		after := replayVisibleTree(t, d, rescan)
		for _, c := range visibilityCases {
			ce, ok := after[c.name]
			checkEntry(t, c, ok, ce.Kind, ce.Errno)
		}
	}
	testMutations(t, d)
}

// Retain the real directory handles, watches and metadata. Invalidate only
// the remembered digests so every entry goes through the selected walk.
func replayVisibleTree(t *testing.T, d *fakeDaemon, rescan bool) map[string]ChangeItem {
	t.Helper()
	d.s.viewMu.Lock()
	d.s.mu.Lock()
	for _, st := range d.s.dirs {
		for k := range st.children {
			st.children[k] = 0
		}
	}
	d.s.mu.Unlock()
	d.s.viewMu.Unlock()
	d.events = nil
	d.s.startScan(rescan)
	d.s.kick()
	deadline := time.Now().Add(4 * time.Second)
	for {
		d.ping()
		d.s.mu.Lock()
		done := d.s.scan == nil
		d.s.mu.Unlock()
		if done {
			d.ping()
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("scan did not finish")
		}
	}
	return changes(d.events)
}

func testMutations(t *testing.T, d *fakeDaemon) {
	root := d.s.cfg.Root
	create := func(name string, want Errno) { d.ask(OpCreate, RequestBody{Name: name, Mode: 0644}, want) }
	t.Run("E4", func(t *testing.T) {
		for _, op := range []uint16{OpCreate, OpMkdir, OpSymlink} {
			d.ask(op, RequestBody{Name: ".git", Mode: 0755, Target: "x"}, EACCES)
		}
		d.ask(OpRename, RequestBody{Name: "é", ToName: ".git"}, EACCES)
	})
	t.Run("E6", func(t *testing.T) {
		mkdir(t, root, "incomplete/objects")
		put(t, root, "incomplete/HEAD", "head")
		d.ask(OpMkdir, RequestBody{Parent: Path{"incomplete"}, Name: "refs", Mode: 0755}, EACCES)
	})
	t.Run("E7", func(t *testing.T) { d.ask(OpRename, RequestBody{Name: "nested", ToName: "moved"}, EXDEV) })
	t.Run("E8_E9", func(t *testing.T) { create(".CLAUDE. ", EACCES); create("foo.", EINVAL) })
	t.Run("E10_E11_E12_E13_E14_E40", func(t *testing.T) {
		for _, name := range []string{"PROGRA~1", "a:b", "CON", "LPT¹", "con .txt", "a\u200db", "e\u0301", "a?b"} {
			create(name, EINVAL)
		}
	})
	t.Run("E18_E19_E36", func(t *testing.T) {
		for _, target := range []string{"/x", "../../x", "a/../.GiT/hooks", "bare/HEAD", ".claude"} {
			d.ask(OpSymlink, RequestBody{Name: "s", Target: target}, EPERM)
		}
		d.ask(OpSymlink, RequestBody{Parent: Path{"target"}, Name: "relative", Target: "../é"}, OK)
	})
	t.Run("E21", func(t *testing.T) {
		d.ask(OpRename, RequestBody{Name: "existing", ToName: "s"}, EPERM)
		d.ask(OpRename, RequestBody{Name: "added", ToName: "new"}, EXDEV)
	})
	t.Run("E25", func(t *testing.T) {
		put(t, root, "double", "original")
		mustOK(t, os.Link(filepath.Join(root, "double"), filepath.Join(t.TempDir(), "other")))
		p := Path{"double"}
		d.ask(OpWrite, RequestBody{Path: p, Data: []byte("test")}, EPERM)
		d.ask(OpOpen, RequestBody{Path: p, OpenTruncate: true}, EPERM)
		d.ask(OpCreate, RequestBody{Name: "double", Mode: 0644, Truncate: true}, EPERM)
		for _, valid := range []uint32{SetattrSize, SetattrMode, SetattrMtime} {
			d.ask(OpSetattr, RequestBody{Path: p, Valid: valid, SetMode: 0644, MtimeKind: TimeNow}, EPERM)
		}
		d.ask(OpRead, RequestBody{Path: p, Size: 1}, OK)
		d.ask(OpUnlink, RequestBody{Name: "double"}, OK)
	})
	t.Run("E26_E30_E42_E45", func(t *testing.T) {
		// LINK, special MKNOD, xattrs and FALLOCATE have no request encoding. A daemon sending any unassigned opcode is disconnected.
		for _, op := range []uint16{20, 21, 22, 23} {
			other := daemon(t, Config{})
			other.send(other.makeRequest(op, RequestBody{}))
			end := other.until(MsgTypeEnd).Body.(*EndBody)
			if !strings.Contains(end.Text, ProtoUnknownOp) {
				t.Fatal(end)
			}
		}
	})
	t.Run("E31", func(t *testing.T) {
		for _, n := range []string{"lefthook.yml", ".lefthook.yml", "lefthook-local.yml", ".pre-commit-config.yaml", ".overcommit.yml", "AGENTS.md", ".codex", ".envrc"} {
			create(n, EACCES)
		}
		b := RequestBody{Path: Path{"CLAUDE.md"}, Name: "CLAUDE.md", Mode: 0755, OpenTruncate: true, Data: []byte("x"), Target: "x", ToName: "new"}
		for _, op := range []uint16{OpCreate, OpWrite, OpMkdir, OpOpen, OpSetattr, OpUnlink, OpRmdir, OpRename, OpSymlink} {
			d.ask(op, b, EACCES)
		}
		d.ask(OpRename, RequestBody{Name: "é", ToName: "CLAUDE.md"}, EACCES)
	})
	t.Run("E32", func(t *testing.T) {
		r := t.TempDir()
		gitIn(t, r, "init", "-q")
		put(t, r, "config.inc", "[core]\n hooksPath = first\n")
		gitIn(t, r, "config", "include.path", "../config.inc")
		g := daemon(t, Config{Root: r})
		g.ask(OpCreate, RequestBody{Name: "config.inc", Mode: 0644}, EACCES)
		g.ask(OpCreate, RequestBody{Name: "first", Mode: 0644}, EACCES)
		put(t, r, "config.inc", "[core]\n hooksPath = second-dir\n")
		g.ask(OpCreate, RequestBody{Name: "second-dir", Mode: 0644}, EACCES)
		g.ask(OpCreate, RequestBody{Name: "first", Mode: 0644}, OK)
		gitIn(t, r, "config", "core.hooksPath", ".")
		g.ask(OpCreate, RequestBody{Name: "current-root", Mode: 0644}, EACCES)
	})
	t.Run("E33", func(t *testing.T) {
		put(t, root, "with/.husky/example", "x")
		d.ask(OpRename, RequestBody{Name: "with", ToName: "new"}, EXDEV)
	})
	t.Run("E34", func(t *testing.T) { create("example.lnk", OK) })
	t.Run("E35", func(t *testing.T) {
		for _, name := range []string{"", ".", "..", "a/b", "\x00", "/x"} {
			bad := daemon(t, Config{})
			bad.send(bad.makeRequest(OpBulkread, RequestBody{Names: []BulkName{{Name: name}}}))
			if e := bad.until(MsgTypeEnd).Body.(*EndBody); !strings.Contains(e.Text, ProtoMalformedPath) {
				t.Fatal(e)
			}
		}
	})
	t.Run("E37_E38_E39", func(t *testing.T) {
		if checkCaps(10, 4095, Path{strings.Repeat("a", 256)}) != ENAMETOOLONG {
			t.Fatal("256 byte component")
		}
		p := make(Path, MaxDepth)
		for i := range p {
			p[i] = "d"
		}
		d.ask(OpLookup, RequestBody{Parent: p, Name: "f"}, ENAMETOOLONG)
		for i := range p {
			p[i] = strings.Repeat("d", 64)
		}
		d.ask(OpGetattr, RequestBody{Path: p}, ENAMETOOLONG)
	})
	t.Run("E41", func(t *testing.T) {
		d.ask(OpSetattr, RequestBody{Valid: SetattrMode, SetMode: 0755}, EPERM)
		for _, mode := range []uint32{04555, 02644, 01644, 0400} {
			d.ask(OpSetattr, RequestBody{Path: Path{"é"}, Valid: SetattrMode, SetMode: mode}, EPERM)
		}
	})
	t.Run("E43", func(t *testing.T) {
		ro := daemon(t, Config{ReadOnly: true})
		for _, op := range []uint16{OpOpen, OpWrite, OpCreate, OpMkdir, OpSymlink, OpUnlink, OpRmdir, OpRename, OpSetattr} {
			ro.ask(op, RequestBody{Path: Path{"f"}, Name: "f", ToName: "g", Target: "x", Mode: 0755, OpenTruncate: true}, EROFS)
		}
	})
	t.Run("E44", func(t *testing.T) {
		dir, e := d.s.root.walk(nil)
		if e != OK {
			t.Fatal(e)
		}
		defer dir.close()
		st, e := dir.stat("é")
		if e != OK {
			t.Fatal(e)
		}
		st.id.Ino++
		if f, e := dir.openFile("é", st, true, false); e != ENOENT {
			if f != nil {
				f.Close()
			}
			t.Fatal("changed identity accepted", e)
		}
	})
	t.Run("E46_E47", func(t *testing.T) {
		g := daemon(t, Config{space: func() (uint64, uint64, error) { return 10 << 30, 4 << 30, nil }})
		g.ask(OpCreate, RequestBody{Name: "f", Mode: 0644}, ENOSPC)
		d.s.lim.mu.Lock()
		d.s.lim.entryCap = d.s.lim.entries
		d.s.lim.growthCap = d.s.lim.growth
		d.s.lim.mu.Unlock()
		create("over", EDQUOT)
		d.ask(OpSetattr, RequestBody{Path: Path{"é"}, Valid: SetattrSize, SetSize: 1 << 20}, EDQUOT)
	})
}

func TestMountEscapeTableMountPoint(t *testing.T) {
	// /dev/shm is a separate tmpfs on Linux CI. This read-only fixture requires no mount privilege.
	d := daemon(t, Config{Root: "/dev", ReadOnly: true, Excludes: []string{"fd", "pts", "mqueue"}})
	p := Path{"shm"}
	tree := treeEntries(d.ask(OpTree, RequestBody{}, OK).Tree)
	e := tree["shm"]
	if e.Kind != EntryRefused || e.Errno != uint32(EXDEV) {
		t.Fatalf("E28: /dev/shm must be a child mount on Linux CI: %+v", e)
	}
	for _, op := range []uint16{OpGetattr, OpRead, OpListdir, OpBulkread} {
		d.ask(op, RequestBody{Path: p, Names: []BulkName{{Name: "item"}}}, EXDEV)
	}
	d.ask(OpLookup, RequestBody{Parent: p, Name: "item"}, EXDEV)
	entry := d.ask(OpLookup, RequestBody{Name: "shm"}, OK).Entry
	if entry.Errno != uint32(EXDEV) {
		t.Fatal(entry)
	}
	b := d.ask(OpBulkread, RequestBody{Names: []BulkName{{Name: "shm"}}}, OK)
	if b.Bulk[0].Outcome != BulkNotServedFile {
		t.Fatal("E27 bulk opened mount point")
	}
	entries := d.ask(OpListdir, RequestBody{}, OK).Entries
	if !slices.ContainsFunc(entries, func(e Entry) bool { return e.Name == "shm" && e.Errno == uint32(EXDEV) }) {
		t.Fatal("E28 missing from listing")
	}
	// Deliver the kernel watch's name without changing the host's mount table.
	d.s.mu.Lock()
	wd := d.s.dirs[""].wd
	d.s.mu.Unlock()
	d.events = nil
	d.s.applyEvents([]fsEvent{{wd: wd, name: "shm", flags: evEntries}})
	d.ping()
	check := func(snapshot map[string]ChangeItem) {
		t.Helper()
		e := snapshot["shm"]
		if e.Kind != EntryRefused || e.Errno != uint32(EXDEV) {
			t.Fatal("mount point on change stream", e)
		}
		for path := range snapshot {
			if strings.HasPrefix(path, "shm/") {
				t.Fatal("change stream crossed the mount", path)
			}
		}
	}
	check(changes(d.events))
	for _, rescan := range []bool{true, false} {
		check(replayVisibleTree(t, d, rescan))
	}
}
