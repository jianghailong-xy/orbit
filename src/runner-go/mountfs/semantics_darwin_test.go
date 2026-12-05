//go:build darwin

package mountfs

import (
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync/atomic"
	"syscall"
	"testing"
	"time"
)

// §5 on macOS: APFS only (§5.1), modes (§5.2), times (§5.3), F_FULLFSYNC and renameatx_np
// (§4, §5.5), and names on case-insensitive and case-sensitive APFS (§5.6). Extended attributes
// have no request at all (E42, in TestMountEscapeTable's E26_E30_E42_E45).

// TestMountMacRootChecks: a worktree on HFS+ is refused with the reason; one on an APFS volume
// other than the system's is served.
func TestMountMacRootChecks(t *testing.T) {
	base := t.TempDir()
	attachImage(t, "HFS+", filepath.Join(base, "hfs"))
	mkdir(t, base, "hfs/work")
	if _, err := New(Config{Root: filepath.Join(base, "hfs/work")}); err == nil || !strings.Contains(err.Error(), "A mount on a Mac serves APFS only.") {
		t.Fatalf("a worktree on HFS+ was served: %v", err)
	}
	attachImage(t, "APFS", filepath.Join(base, "apfs"))
	mkdir(t, base, "apfs/work")
	d := daemon(t, Config{Root: filepath.Join(base, "apfs/work")})
	d.ask(OpCreate, RequestBody{Name: "f", Mode: 0644}, OK)
	symlink(t, base, "link", filepath.Join(base, "apfs/work"))
	if _, err := New(Config{Root: filepath.Join(base, "link")}); err == nil {
		t.Fatal("a link was served as the root")
	}
}

// TestMountMacModes: the permission bits pass through both ways; a create's and a mkdir's mode is
// the sandbox's, with no umask of the runner's applied again.
func TestMountMacModes(t *testing.T) {
	old := syscall.Umask(0o077)
	defer syscall.Umask(old)
	root := t.TempDir()
	d := daemon(t, Config{Root: root})
	if a := d.ask(OpCreate, RequestBody{Name: "f", Mode: 0o644}, OK).Attrs; a.Mode&0o7777 != 0o644 {
		t.Fatalf("create's mode %o", a.Mode)
	}
	if a := d.ask(OpMkdir, RequestBody{Name: "d", Mode: 0o750}, OK).Attrs; a.Mode&0o7777 != 0o750 {
		t.Fatalf("mkdir's mode %o", a.Mode)
	}
	for name, want := range map[string]os.FileMode{"f": 0o644, "d": 0o750} {
		st, err := os.Stat(filepath.Join(root, name))
		mustOK(t, err)
		if st.Mode().Perm() != want {
			t.Fatalf("%s on the runner: %o", name, st.Mode().Perm())
		}
	}
	if a := d.ask(OpSetattr, RequestBody{Path: Path{"f"}, Valid: SetattrMode, SetMode: 0o600}, OK).Attrs; a.Mode&0o7777 != 0o600 {
		t.Fatalf("chmod's reply %o", a.Mode)
	}
	mustOK(t, os.Chmod(filepath.Join(root, "f"), 0o640))
	if a := d.ask(OpGetattr, RequestBody{Path: Path{"f"}}, OK).Attrs; a.Mode&0o7777 != 0o640 {
		t.Fatalf("the runner's chmod %o", a.Mode)
	}
	// A file the runner made readable by nobody but its owner's writes still takes a chmod.
	mustOK(t, os.WriteFile(filepath.Join(root, "w"), nil, 0o200))
	mustOK(t, os.Chmod(filepath.Join(root, "w"), 0o200))
	d.ask(OpSetattr, RequestBody{Path: Path{"w"}, Valid: SetattrMode, SetMode: 0o600}, OK)
}

// TestMountMacTimes: mtime and atime are set as given, to the nanosecond on APFS; ctime is the
// runner's.
func TestMountMacTimes(t *testing.T) {
	root := t.TempDir()
	d := daemon(t, Config{Root: root})
	put(t, root, "f", "x")
	before := time.Now()
	const mtime, atime = int64(1234567890123456789), int64(1134567890987654321)
	a := d.ask(OpSetattr, RequestBody{Path: Path{"f"}, Valid: SetattrMtime | SetattrAtime,
		MtimeKind: TimeValue, Mtime: mtime, AtimeKind: TimeValue, Atime: atime}, OK).Attrs
	if a.Mtime != mtime || a.Atime != atime || a.Ctime < before.UnixNano()-int64(time.Second) {
		t.Fatalf("times %+v", a)
	}
	st, err := os.Stat(filepath.Join(root, "f"))
	mustOK(t, err)
	if st.ModTime().UnixNano() != mtime {
		t.Fatalf("mtime on the runner %v", st.ModTime().UnixNano())
	}
	a = d.ask(OpSetattr, RequestBody{Path: Path{"f"}, Valid: SetattrMtime, MtimeKind: TimeNow}, OK).Attrs
	if a.Mtime < before.UnixNano() || a.Atime != atime {
		t.Fatalf("now %+v", a)
	}
	d.ask(OpMkdir, RequestBody{Name: "d", Mode: 0o755}, OK)
	if a := d.ask(OpSetattr, RequestBody{Path: Path{"d"}, Valid: SetattrMtime, MtimeKind: TimeValue, Mtime: mtime}, OK).Attrs; a.Mtime != mtime {
		t.Fatalf("a directory's mtime %+v", a)
	}
	d.ask(OpSymlink, RequestBody{Name: "l", Target: "f"}, OK)
	if a := d.ask(OpSetattr, RequestBody{Path: Path{"l"}, Valid: SetattrMtime, MtimeKind: TimeValue, Mtime: mtime}, OK).Attrs; a.Mtime != mtime {
		t.Fatalf("a link's mtime %+v", a)
	}
}

// TestMountMacFullFsync: FSYNC and FSYNCDIR are F_FULLFSYNC, with or without "data only".
func TestMountMacFullFsync(t *testing.T) {
	var calls atomic.Int32
	real := fullFsync
	fullFsync = func(fd int) error { calls.Add(1); return real(fd) }
	defer func() { fullFsync = real }()
	root := t.TempDir()
	d := daemon(t, Config{Root: root})
	put(t, root, "d/f", "x")
	d.ask(OpFsync, RequestBody{Path: Path{"d", "f"}}, OK)
	d.ask(OpFsync, RequestBody{Path: Path{"d", "f"}, Datasync: true}, OK)
	d.ask(OpFsyncdir, RequestBody{Path: Path{"d"}}, OK)
	d.ask(OpFsyncdir, RequestBody{}, OK)
	if n := calls.Load(); n != 4 {
		t.Fatalf("F_FULLFSYNC %d times", n)
	}
}

// TestMountMacRenameFlags: RENAME_NOREPLACE is renameatx_np's RENAME_EXCL and RENAME_EXCHANGE its
// RENAME_SWAP (§5.5); both together, and RENAME_WHITEOUT, are EINVAL.
func TestMountMacRenameFlags(t *testing.T) {
	root := t.TempDir()
	d := daemon(t, Config{Root: root})
	put(t, root, "a", "A")
	put(t, root, "b", "B")
	d.ask(OpRename, RequestBody{Name: "a", ToName: "b", Flags: renameNoReplace}, EEXIST)
	d.ask(OpRename, RequestBody{Name: "a", ToName: "b", Flags: renameExchange}, OK)
	for name, want := range map[string]string{"a": "B", "b": "A"} {
		got, err := os.ReadFile(filepath.Join(root, name))
		mustOK(t, err)
		if string(got) != want {
			t.Fatalf("%s after the exchange: %q", name, got)
		}
	}
	d.ask(OpRename, RequestBody{Name: "a", ToName: "c", Flags: renameNoReplace}, OK)
	d.ask(OpRename, RequestBody{Name: "c", ToName: "a", Flags: renameNoReplace | renameExchange}, EINVAL)
	d.ask(OpRename, RequestBody{Name: "c", ToName: "a", Flags: 4}, EINVAL) // RENAME_WHITEOUT
}

func storedNames(t *testing.T, dir string) []string {
	t.Helper()
	entries, err := os.ReadDir(dir)
	mustOK(t, err)
	var out []string
	for _, e := range entries {
		out = append(out, e.Name())
	}
	return out
}

// TestMountMacCaseInsensitive is §5.6 on case-insensitive APFS: a name that differs from a
// stored one only by case or normalization is absent to a lookup (the stored-name check), and
// creating it is EEXIST, which the OS answers; a rename that changes only case works, in place; a
// rename onto another file's case alias is EEXIST, never a replacement of a file the sandbox was
// not shown at that name. On case-sensitive APFS the two names are two files.
func TestMountMacCaseInsensitive(t *testing.T) {
	base := t.TempDir()
	attachImage(t, "APFS", filepath.Join(base, "ci"))
	root := filepath.Join(base, "ci/work")
	mkdir(t, base, "ci/work")
	put(t, root, "foo", "foo")
	if _, err := os.Stat(filepath.Join(root, "FOO")); err != nil {
		t.Fatal("the image is not case-insensitive:", err)
	}
	d := daemon(t, Config{Root: root})
	d.ask(OpLookup, RequestBody{Name: "FOO"}, ENOENT)
	d.ask(OpGetattr, RequestBody{Path: Path{"FOO"}}, ENOENT)
	d.ask(OpRead, RequestBody{Path: Path{"Foo"}, Size: 8}, ENOENT)
	d.ask(OpCreate, RequestBody{Name: "Foo", Mode: 0o644}, EEXIST)
	d.ask(OpMkdir, RequestBody{Name: "FOO", Mode: 0o755}, EEXIST)
	d.ask(OpRename, RequestBody{Name: "foo", ToName: "Foo"}, OK)
	if got := storedNames(t, root); !slices.Equal(got, []string{"Foo"}) {
		t.Fatalf("after a case-only rename: %v", got)
	}
	put(t, root, "bar", "bar")
	put(t, root, "x", "x")
	d.ask(OpRename, RequestBody{Name: "x", ToName: "BAR"}, EEXIST)
	if got, err := os.ReadFile(filepath.Join(root, "bar")); err != nil || string(got) != "bar" {
		t.Fatalf("bar after a rename onto its alias: %q %v", got, err)
	}
	d.ask(OpRename, RequestBody{Name: "x", ToName: "bar"}, OK) // the stored name: an ordinary replace
	// Normalization: APFS finds an NFD name for a stored NFC one on every volume.
	put(t, root, "é", "nfc")
	d.ask(OpLookup, RequestBody{Name: "é"}, ENOENT)
	d.ask(OpLookup, RequestBody{Name: "é"}, OK)
	// Through the walk: a directory asked for by another case is not walked into.
	put(t, root, "Dir/f", "x")
	d.ask(OpGetattr, RequestBody{Path: Path{"dir", "f"}}, ENOENT)
	d.ask(OpGetattr, RequestBody{Path: Path{"Dir", "f"}}, OK)

	attachImage(t, "Case-sensitive APFS", filepath.Join(base, "cs"))
	csRoot := filepath.Join(base, "cs/work")
	mkdir(t, base, "cs/work")
	put(t, csRoot, "foo", "foo")
	cs := daemon(t, Config{Root: csRoot})
	cs.ask(OpCreate, RequestBody{Name: "Foo", Mode: 0o644}, OK)
	if got := storedNames(t, csRoot); !slices.Equal(got, []string{"Foo", "foo"}) {
		t.Fatalf("on case-sensitive APFS: %v", got)
	}
	cs.ask(OpLookup, RequestBody{Name: "é"}, ENOENT)
}
