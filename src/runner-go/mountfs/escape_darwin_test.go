//go:build darwin

package mountfs

import (
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"

	"golang.org/x/sys/unix"
)

// The macOS column of §3.5 (escape_unix_test.go holds what Linux and macOS share). On a Mac:
//
//   - E24: a dataless file (SF_DATALESS) is listed and refused with EACCES, and never opened,
//     since an open would download it. Only a File Provider can make a file dataless, under an
//     entitlement no test has, so the fixture asks for the flag with chflags and, when the system
//     refuses it, marks the file as dataless at the walk's stat (datalessForTest). Either way the
//     spec asserts that no path of the escape table opened it, and a file that really was
//     dataless is still dataless at the end.
//   - E8, E14: APFS finds `Readme.TXT` for a stored `README.txt` on a case-insensitive volume, and
//     an NFD `é` for a stored NFC one on every volume; the stored-name check makes both absent.
//   - E27, E28: a disk image attached inside the worktree is a mount point.

const placeholderKind = "refused"

var osVisibilityCases = []visibilityCase{{"E8", "README.txt", "file"}, {"E8", "Readme.TXT", "absent"}}

var placeholders struct {
	sync.Mutex
	ids    map[FileID]string // a dataless file's identity → its path
	real   map[string]bool   // the paths the system itself made dataless
	opened []string
}

// makePlaceholder makes name a dataless file, for the life of the test.
func makePlaceholder(t *testing.T, root, name string) {
	t.Helper()
	path := filepath.Join(root, name)
	mustOK(t, os.WriteFile(path, []byte("fixture"), 0644))
	real := unix.Chflags(path, unix.SF_DATALESS) == nil && isDataless(path)
	var st unix.Stat_t
	mustOK(t, unix.Lstat(path, &st))
	id := FileID{Dev: uint64(uint32(st.Dev)), Ino: st.Ino, Btime: st.Btim.Nano()}
	placeholders.Lock()
	defer placeholders.Unlock()
	if placeholders.ids == nil {
		placeholders.ids, placeholders.real, placeholders.opened = map[FileID]string{}, map[string]bool{}, nil
		datalessForTest = func(id FileID) bool {
			placeholders.Lock()
			defer placeholders.Unlock()
			_, ok := placeholders.ids[id]
			return ok
		}
		openedForTest = func(id FileID) {
			placeholders.Lock()
			defer placeholders.Unlock()
			if p, ok := placeholders.ids[id]; ok {
				placeholders.opened = append(placeholders.opened, p)
			}
		}
		t.Cleanup(func() {
			placeholders.Lock()
			ids, realOnes, opened := placeholders.ids, placeholders.real, placeholders.opened
			placeholders.ids, placeholders.real, placeholders.opened = nil, nil, nil
			datalessForTest, openedForTest = nil, nil
			placeholders.Unlock()
			if len(opened) > 0 {
				t.Errorf("E24: a dataless file was opened: %v", opened)
			}
			for id, p := range ids {
				// The fixture's files may have been renamed (the staged copy becomes "added/…").
				t.Logf("E24: dataless file %v (%s): made dataless by the system: %v", id, p, realOnes[p])
			}
		})
	}
	placeholders.ids[id] = path
	placeholders.real[path] = real
	if real {
		t.Cleanup(func() {
			if _, err := os.Lstat(path); err == nil && !isDataless(path) {
				t.Errorf("E24: %s is no longer dataless", path)
			}
		})
	}
}

func isDataless(path string) bool {
	var st unix.Stat_t
	return unix.Lstat(path, &st) == nil && st.Flags&unix.SF_DATALESS != 0
}

// attachImage makes a disk image of the file system fs ("APFS", "Case-sensitive APFS", "HFS+")
// and attaches it at the directory at, until the test ends.
func attachImage(t *testing.T, fs, at string) {
	t.Helper()
	img := filepath.Join(t.TempDir(), "volume.dmg")
	run := func(args ...string) {
		t.Helper()
		if out, err := exec.Command("hdiutil", args...).CombinedOutput(); err != nil {
			t.Fatalf("hdiutil %s: %s: %v", strings.Join(args, " "), out, err)
		}
	}
	run("create", "-quiet", "-size", "64m", "-fs", fs, "-volname", "orbit-mount-spec", img)
	mustOK(t, os.MkdirAll(at, 0755))
	run("attach", "-quiet", "-nobrowse", "-noverify", "-noautoopen", "-mountpoint", at, img)
	t.Cleanup(func() { _ = exec.Command("hdiutil", "detach", "-force", at).Run() })
}

// TestMountEscapeTableMountPoint is E27 and E28 on a Mac: an APFS image attached inside the
// worktree, after the mount (so a CHANGE names it) and before another (so TREE does).
func TestMountEscapeTableMountPoint(t *testing.T) {
	root := t.TempDir()
	mkdir(t, root, "vol")
	early := daemon(t, Config{Root: root, ReadOnly: true})
	early.ask(OpTree, RequestBody{}, OK)
	attachImage(t, "APFS", filepath.Join(root, "vol"))
	put(t, root, "vol/item", "on another volume")
	check := func(snapshot map[string]ChangeItem) {
		t.Helper()
		e := snapshot["vol"]
		if e.Kind != EntryRefused || e.Errno != uint32(EXDEV) {
			t.Fatalf("E28: the mount point on the change stream: %+v", e)
		}
		for path := range snapshot {
			if strings.HasPrefix(path, "vol/") {
				t.Fatal("the change stream crossed the mount", path)
			}
		}
	}
	early.pingUntil(func() bool { return changes(early.events)["vol"].Kind == EntryRefused })
	check(changes(early.events))
	for _, rescan := range []bool{true, false} {
		check(replayVisibleTree(t, early, rescan))
	}

	d := daemon(t, Config{Root: root, ReadOnly: true})
	p := Path{"vol"}
	e := treeEntries(d.ask(OpTree, RequestBody{}, OK).Tree)["vol"]
	if e.Kind != EntryRefused || e.Errno != uint32(EXDEV) {
		t.Fatalf("E28: the mount point in TREE: %+v", e)
	}
	for _, op := range []uint16{OpGetattr, OpRead, OpListdir, OpBulkread} {
		d.ask(op, RequestBody{Path: p, Names: []BulkName{{Name: "item"}}}, EXDEV)
	}
	d.ask(OpLookup, RequestBody{Parent: p, Name: "item"}, EXDEV) // E27
	if entry := d.ask(OpLookup, RequestBody{Name: "vol"}, OK).Entry; entry.Errno != uint32(EXDEV) {
		t.Fatal(entry)
	}
	if b := d.ask(OpBulkread, RequestBody{Names: []BulkName{{Name: "vol"}}}, OK); b.Bulk[0].Outcome != BulkNotServedFile {
		t.Fatal("E27: BULKREAD opened the mount point")
	}
	entries := d.ask(OpListdir, RequestBody{}, OK).Entries
	if !slices.ContainsFunc(entries, func(e Entry) bool { return e.Name == "vol" && e.Errno == uint32(EXDEV) }) {
		t.Fatal("E28: the mount point is missing from the listing")
	}
}

// TestMountMacPathCap is E39 on a Mac: the full path on the runner is held to 1,023 bytes.
func TestMountMacPathCap(t *testing.T) {
	d := daemon(t, Config{})
	var p Path
	full := len(d.s.root.final)
	for full+1+200+1+50 <= maxFullPathBytes { // leaves 50 to 250 bytes for the last name
		comp := strings.Repeat("d", 200)
		d.ask(OpMkdir, RequestBody{Parent: p, Name: comp, Mode: 0755}, OK)
		p = append(p, comp)
		full += 1 + len(comp)
	}
	exact := strings.Repeat("f", maxFullPathBytes-full-1)
	d.ask(OpCreate, RequestBody{Parent: p, Name: exact, Mode: 0644}, OK)
	d.ask(OpGetattr, RequestBody{Path: append(append(Path{}, p...), exact)}, OK)
	d.ask(OpCreate, RequestBody{Parent: p, Name: exact + "g", Mode: 0644}, ENAMETOOLONG)
	d.ask(OpLookup, RequestBody{Parent: p, Name: exact + "g"}, ENAMETOOLONG)
}
