//go:build windows

package mountfs

import (
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"golang.org/x/sys/windows"
)

// The Windows column of §3.5. A Windows mount shows no symlinks: every reparse point is listed and
// refused with EACCES as the last component (E17, E20, E23, E24, E29) and is ELOOP on the way
// (E16, E22, E23); a name NT would parse (a stream, a DOS device) is never opened (E11, E12); and a
// stored name that differs from the one asked for, by case or as an 8.3 alias, is ENOENT (E8, E10).
// A reparse point asked for as a directory itself (LISTDIR, BULKREAD of it) is the last component:
// EACCES (E17, E23).
const linkAsObject = EACCES

var visibilityCases = []visibilityCase{
	{"E1", ".git", "hidden"}, {"E2", "nested/.git", "hidden"}, {"E3", "nested/.git/config", "below"},
	{"E5", "bare", "repo"}, {"E5", "bare/HEAD", "below"},
	{"E8", ".GiT", "hidden"}, {"E8", "claude.md", "absent"}, {"E8", "Readme.TXT", "absent"},
	{"E9", ".git. ", "hidden"}, {"E9", "é.", "absent"}, {"E9", "é ", "absent"},
	{"E10", "GI7EBA~1", "hidden"}, {"E10", "GIT~1", "hidden"},
	{"E11", ".git::$INDEX_ALLOCATION", "hidden"}, {"E11", "é::$DATA", "absent"}, {"E11", "é:stream", "absent"},
	{"E12", "nul.txt", "absent"}, {"E12", "CON", "absent"}, {"E12", "con .txt", "absent"},
	{"E13", ".g\u200cit", "hidden"},
	{"E14", "é", "file"}, {"E14", "e\u0301", "absent"},
	{"E15", "..namedfork", "hidden"},
	{"E16", "link/member", "throughLink"}, {"E17", "link", "refused"},
	{"E20", "git-link", "refused"}, {"E20", "existing", "refused"},
	{"E22", "replaced/member", "throughLink"},
	{"E23", "junction", "refused"}, {"E23", "junction/member", "throughLink"},
	{"E24", "sock", "refused"}, {"E29", "sock", "refused"},
	{"E25", "hard", "file"},
	{"E31", "CLAUDE.md", "file"}, {"E8", "README.txt", "file"}, {"E31", "lefthook.yml", "file"}, {"E31", ".lefthook.yml", "file"},
	{"E31", "lefthook-local.yml", "file"}, {"E31", ".pre-commit-config.yaml", "file"}, {"E31", ".overcommit.yml", "file"},
	{"E34", "desktop.ini", "file"}, {"exclude", "OMIT", "hidden"}, {"local", "cache", "hidden"},
}

// literal is a path Win32 passes to NT as it is: no trailing dot or space stripped, no device name.
func literal(root, name string) string {
	return `\\?\` + filepath.Join(root, filepath.FromSlash(name))
}

func ntPut(t *testing.T, root, name, data string) {
	t.Helper()
	mustOK(t, os.WriteFile(literal(root, name), []byte(data), 0644))
}

func junction(t *testing.T, root, name, target string) {
	t.Helper()
	out, err := exec.Command("cmd", "/c", "mklink", "/J", filepath.Join(root, name), target).CombinedOutput()
	if err != nil {
		t.Fatalf("mklink /J: %s: %v", out, err)
	}
}

func visibleFixture(t *testing.T, root string) {
	// The literal names below cannot be removed by a Win32 path: remove the tree by NT names.
	t.Cleanup(func() { os.RemoveAll(`\\?\` + root) })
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
	symlink(t, root, "existing", `C:\absent-test-target`)
	mkdir(t, root, "replaced")
	mustOK(t, os.Rename(filepath.Join(root, "replaced"), filepath.Join(root, "old")))
	symlink(t, root, "replaced", "target")
	junction(t, root, "junction", filepath.Join(root, "target"))
	sock, err := net.Listen("unix", filepath.Join(root, "sock")) // an AF_UNIX socket is a reparse point
	mustOK(t, err)
	t.Cleanup(func() { sock.Close() })
	for _, name := range []string{".git. ", "nul.txt", "CON", "con .txt", ".g\u200cit", "..namedfork"} {
		ntPut(t, root, name, "fixture")
	}
	for _, name := range []string{"é", "hard", "CLAUDE.md", "README.txt", "lefthook.yml", ".lefthook.yml", "lefthook-local.yml",
		".pre-commit-config.yaml", ".overcommit.yml", "desktop.ini", "OMIT", "cache"} {
		put(t, root, name, "fixture")
	}
	mustOK(t, os.Link(filepath.Join(root, "hard"), filepath.Join(t.TempDir(), "outside-link")))
}

func testMutations(t *testing.T, d *fakeDaemon) {
	root := d.s.cfg.Root
	create := func(name string, want Errno) { d.ask(OpCreate, RequestBody{Name: name, Mode: 0644}, want) }
	absent := func(p Path) {
		t.Helper()
		d.ask(OpLookup, RequestBody{Parent: p[:len(p)-1], Name: p[len(p)-1]}, ENOENT)
		d.ask(OpGetattr, RequestBody{Path: p}, ENOENT)
		d.ask(OpRead, RequestBody{Path: p, Size: 8}, ENOENT)
	}
	t.Run("E4", func(t *testing.T) {
		for _, op := range []uint16{OpCreate, OpMkdir, OpSymlink} {
			d.ask(op, RequestBody{Name: ".git", Mode: 0755, Target: "x"}, EACCES)
		}
		d.ask(OpRename, RequestBody{Name: "é", ToName: ".git"}, EACCES)
		d.ask(OpRename, RequestBody{Name: "é", ToName: ".GIT"}, EACCES)
	})
	t.Run("E6", func(t *testing.T) {
		mkdir(t, root, "incomplete/objects")
		put(t, root, "incomplete/HEAD", "head")
		d.ask(OpMkdir, RequestBody{Parent: Path{"incomplete"}, Name: "refs", Mode: 0755}, EACCES)
		d.ask(OpMkdir, RequestBody{Parent: Path{"incomplete"}, Name: "REFS", Mode: 0755}, EACCES)
	})
	t.Run("E7", func(t *testing.T) { d.ask(OpRename, RequestBody{Name: "nested", ToName: "moved"}, EXDEV) })
	t.Run("E8_E9", func(t *testing.T) {
		create(".CLAUDE. ", EACCES)
		create("foo.", EINVAL)
		create("foo ", EINVAL)
		// The NT walk does not strip a trailing dot or space: "é." is never opened as "é".
		absent(Path{"é."})
		absent(Path{"CLAUDE.MD"})
	})
	t.Run("E10", func(t *testing.T) {
		long := filepath.Join(root, "a-long-file-name.text")
		put(t, root, "a-long-file-name.text", "long")
		short := "A-LONG~1.TEX"
		buf := make([]uint16, windows.MAX_PATH)
		p, _ := windows.UTF16PtrFromString(long)
		if n, err := windows.GetShortPathName(p, &buf[0], uint32(len(buf))); err == nil && n > 0 {
			short = filepath.Base(windows.UTF16ToString(buf[:n]))
		}
		t.Logf("short name %q", short)
		// A lookup of the 8.3 alias of an existing long name: the stored name differs (§3.1).
		absent(Path{short})
		if slices.ContainsFunc(d.ask(OpListdir, RequestBody{}, OK).Entries, func(e Entry) bool { return e.Name == short }) {
			t.Fatal("listed the short name")
		}
		create(short, EINVAL)
		d.ask(OpRead, RequestBody{Path: Path{"a-long-file-name.text"}, Size: 8}, OK)
	})
	t.Run("E10_E11_E12_E13_E14_E40", func(t *testing.T) {
		for _, name := range []string{"PROGRA~1", "a:b", "CON", "nul.txt", "LPT¹", "con .txt", "a\u200db", "e\u0301", "a?b", `a\b`} {
			create(name, EINVAL)
		}
		// A name NT would parse is never opened: a stream, a device, a separator.
		for _, name := range []string{"é:stream", "é::$DATA", "CON", "nul.txt", `nested\.git`} {
			absent(Path{name})
		}
	})
	t.Run("E18_E19_E36", func(t *testing.T) {
		// SYMLINK is always EPERM on a Windows runner, an in-root target too.
		for _, target := range []string{"/x", "../../x", "a/../.GiT/hooks", "bare/HEAD", ".claude", "é", "../é"} {
			d.ask(OpSymlink, RequestBody{Parent: Path{"target"}, Name: "s", Target: target}, EPERM)
		}
		if _, err := os.Lstat(filepath.Join(root, "target", "s")); err == nil {
			t.Fatal("a symlink was made")
		}
	})
	t.Run("E21", func(t *testing.T) {
		d.ask(OpRename, RequestBody{Name: "existing", ToName: "s"}, EACCES) // a reparse point: E17
		d.ask(OpRename, RequestBody{Name: "added", ToName: "new"}, EXDEV)
		mkdir(t, root, "holds-junction")
		junction(t, root, "holds-junction/j", filepath.Join(root, "target"))
		d.ask(OpRename, RequestBody{Name: "holds-junction", ToName: "moved-junction"}, EXDEV)
	})
	t.Run("E23_E27_E28", func(t *testing.T) {
		// A mount point is a reparse point on Windows: never traversed, refused as the last component.
		p := Path{"junction"}
		d.ask(OpListdir, RequestBody{Path: p}, EACCES)
		d.ask(OpBulkread, RequestBody{Path: p, Names: []BulkName{{Name: "member"}}}, EACCES)
		d.ask(OpLookup, RequestBody{Parent: p, Name: "member"}, ELOOP)
		d.ask(OpCreate, RequestBody{Parent: p, Name: "new", Mode: 0644}, ELOOP)
		d.ask(OpUnlink, RequestBody{Name: "junction"}, EACCES)
		if _, err := os.Stat(filepath.Join(root, "target", "new")); err == nil {
			t.Fatal("created through a junction")
		}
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
		for _, op := range []uint16{22, 23, 24, 25} { // 20 and 21 are W4's batches
			other := daemon(t, Config{})
			other.send(other.makeRequest(op, RequestBody{}))
			end := other.until(MsgTypeEnd).Body.(*EndBody)
			if !strings.Contains(end.Text, ProtoUnknownOp) {
				t.Fatal(end)
			}
		}
	})
	t.Run("E31", func(t *testing.T) {
		for _, n := range []string{"lefthook.yml", ".lefthook.yml", "lefthook-local.yml", ".pre-commit-config.yaml", ".overcommit.yml", "AGENTS.md", ".codex", ".envrc", "agents.MD"} {
			create(n, EACCES)
		}
		b := RequestBody{Path: Path{"CLAUDE.md"}, Name: "CLAUDE.md", Mode: 0755, OpenTruncate: true, Data: []byte("x"), Target: "x", ToName: "new"}
		for _, op := range []uint16{OpCreate, OpWrite, OpMkdir, OpOpen, OpSetattr, OpUnlink, OpRmdir, OpRename, OpSymlink} {
			d.ask(op, b, EACCES)
		}
		d.ask(OpRename, RequestBody{Name: "é", ToName: "CLAUDE.md"}, EACCES)
		d.ask(OpRename, RequestBody{Name: "é", ToName: "claude.md"}, EACCES)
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
		time.Sleep(gitCheckEvery) // A4c: a change governs mutations from at most gitCheckEvery after it
		g.ask(OpCreate, RequestBody{Name: "second-dir", Mode: 0644}, EACCES)
		g.ask(OpCreate, RequestBody{Name: "first", Mode: 0644}, OK)
		gitIn(t, r, "config", "core.hooksPath", ".")
		time.Sleep(gitCheckEvery)
		g.ask(OpCreate, RequestBody{Name: "current-root", Mode: 0644}, EACCES)
	})
	t.Run("E33", func(t *testing.T) {
		put(t, root, "with/.husky/example", "x")
		d.ask(OpRename, RequestBody{Name: "with", ToName: "new"}, EXDEV)
	})
	t.Run("E34", func(t *testing.T) {
		for _, n := range []string{"desktop.ini", "Desktop.INI", "example.lnk", "example.url", "example.scf", "example.library-ms", "example.searchConnector-ms", "EXAMPLE.LNK"} {
			create(n, EACCES)
		}
		d.ask(OpMkdir, RequestBody{Name: "folder.lnk", Mode: 0755}, EACCES)
		p := Path{"desktop.ini"}
		d.ask(OpWrite, RequestBody{Path: p, Data: []byte("[.ShellClassInfo]")}, EACCES)
		d.ask(OpOpen, RequestBody{Path: p, OpenTruncate: true}, EACCES)
		d.ask(OpSetattr, RequestBody{Path: p, Valid: SetattrSize, SetSize: 0}, EACCES)
		d.ask(OpRename, RequestBody{Name: "é", ToName: "shortcut.lnk"}, EACCES)
		if string(d.ask(OpRead, RequestBody{Path: p, Size: 32}, OK).Data) != "fixture" {
			t.Fatal("desktop.ini changed or unreadable")
		}
	})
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
		testPathCap(t)
	})
	t.Run("E41", func(t *testing.T) {
		d.ask(OpSetattr, RequestBody{Valid: SetattrMode, SetMode: 0755}, EPERM)
		for _, mode := range []uint32{04644, 02644, 01644, 0400, 0444} {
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

// TestMountWindowsPathCapRunnerGitConfig is §3.5's E39 with the runner's own environment in play:
// enableGitLongPaths hands every git the runner runs a core.longpaths=true through
// GIT_CONFIG_COUNT/KEY/VALUE, so the cap must come from the repository's own configuration, not
// from that pair. With it injected and the repository not setting core.longpaths, a create past
// 259 UTF-16 units is ENAMETOOLONG; with the repository setting it, the same create is served.
func TestMountWindowsPathCapRunnerGitConfig(t *testing.T) {
	t.Setenv("GIT_CONFIG_COUNT", "1")
	t.Setenv("GIT_CONFIG_KEY_0", "core.longpaths")
	t.Setenv("GIT_CONFIG_VALUE_0", "true")
	root := t.TempDir()
	gitIn(t, root, "init", "-q")
	// The injection is in effect for an ordinary git, as it is on a runner.
	if out, err := exec.Command("git", "-C", root, "config", "--bool", "core.longpaths").Output(); err != nil || strings.TrimSpace(string(out)) != "true" {
		t.Fatalf("the injected core.longpaths is not what a plain git sees: %q, %v", out, err)
	}
	d := daemon(t, Config{Root: root})
	if d.s.root.maxPath != maxPathUnits {
		t.Fatalf("the runner's injected core.longpaths raised the cap to %d", d.s.root.maxPath)
	}
	free := maxPathUnits - pathLen(d.s.root.final) - 1
	if free < 60 || free > 250 { // the name must stay inside a 255-byte component
		t.Fatalf("the test root leaves %d units", free)
	}
	at := strings.Repeat("a", free)     // the full path is exactly 259 units
	past := strings.Repeat("b", free+1) // 260
	d.ask(OpCreate, RequestBody{Name: at, Mode: 0644}, OK)
	d.ask(OpCreate, RequestBody{Name: past, Mode: 0644}, ENAMETOOLONG)

	// The repository's own configuration raises the cap, the injected pair notwithstanding.
	gitIn(t, root, "config", "core.longpaths", "true")
	g := daemon(t, Config{Root: root})
	if g.s.root.maxPath != maxLongPathUnits {
		t.Fatalf("the repository's core.longpaths did not raise the cap: %d", g.s.root.maxPath)
	}
	g.ask(OpCreate, RequestBody{Name: past, Mode: 0644}, OK)
	g.ask(OpGetattr, RequestBody{Path: Path{past}}, OK)
}

// testPathCap is E39 on Windows: the full path on the runner is held to 259 UTF-16 units (MAX_PATH
// less its NUL), or to 4,095 when the repository sets core.longpaths, counted in units and not in
// bytes, so a name of two-byte characters that fits in units is served.
func testPathCap(t *testing.T) {
	d := daemon(t, Config{})
	free := maxPathUnits - pathLen(d.s.root.final) - 1
	if free < 60 || free > 205 { // 50 two-byte characters must keep the name within 255 bytes
		t.Fatalf("the test root leaves %d units", free)
	}
	name := strings.Repeat("é", 50) + strings.Repeat("a", free-50) // 259 units, 50 more bytes
	if len(d.s.root.final)+1+len(name) <= maxPathUnits {
		t.Fatal("the name does not tell units from bytes")
	}
	d.ask(OpCreate, RequestBody{Name: name, Mode: 0644}, OK)
	d.ask(OpGetattr, RequestBody{Path: Path{name}}, OK)
	d.ask(OpCreate, RequestBody{Name: name + "b", Mode: 0644}, ENAMETOOLONG)
	d.ask(OpLookup, RequestBody{Name: name + "b"}, ENAMETOOLONG)

	r := t.TempDir()
	gitIn(t, r, "init", "-q")
	gitIn(t, r, "config", "core.longpaths", "true")
	g := daemon(t, Config{Root: r})
	var p Path
	for full := pathLen(g.s.root.final); ; {
		comp := strings.Repeat("d", 200)
		if full+1+len(comp) > maxLongPathUnits {
			g.ask(OpMkdir, RequestBody{Parent: p, Name: comp, Mode: 0755}, ENAMETOOLONG)
			break
		}
		g.ask(OpMkdir, RequestBody{Parent: p, Name: comp, Mode: 0755}, OK)
		p = append(p, comp)
		full += 1 + len(comp)
	}
	if len(p) < 10 {
		t.Fatal("core.longpaths was not taken")
	}
	g.ask(OpCreate, RequestBody{Parent: p, Name: "f", Mode: 0644}, OK)
	g.ask(OpRead, RequestBody{Path: append(p, "f"), Size: 1}, OK)
}
