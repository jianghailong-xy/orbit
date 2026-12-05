//go:build linux

package mountfs

import (
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"golang.org/x/sys/unix"
)

// A symlink asked for as a directory itself (LISTDIR, BULKREAD of it) is served as a link, which is
// not a directory: ELOOP (E17).
const linkAsObject = ELOOP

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
