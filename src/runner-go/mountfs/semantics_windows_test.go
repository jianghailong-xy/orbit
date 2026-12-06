//go:build windows

package mountfs

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"golang.org/x/sys/windows"
)

// A Windows runner refuses every mount, with its reason, until the Windows runner is released
// (plan §6.2.3, project criterion 4). The service asks Supported before it serves anything.
func TestMountWindowsRefusesMount(t *testing.T) {
	err := Supported()
	if err == nil || err.Error() != "Mounts from a Windows machine wait for the Windows runner's release." {
		t.Fatalf("a Windows runner must refuse the mount with its reason, got %v", err)
	}
}

// §5.1 and §6.7.6 on Windows: NTFS only, and never a volume's root, a link or a junction.
func TestMountWindowsRootChecks(t *testing.T) {
	if _, err := New(Config{Root: `C:\`}); err == nil || err.Error() != Supported().Error() {
		t.Fatalf("New served a mount on a Windows runner: %v", err)
	}
	if _, err := New(Config{Root: `C:\`, unreleased: true}); err == nil || !strings.Contains(err.Error(), "a volume's root") {
		t.Fatalf("a volume's root was served: %v", err)
	}
	base := t.TempDir()
	mkdir(t, base, "real")
	junction(t, base, "j", filepath.Join(base, "real"))
	if _, err := New(Config{Root: filepath.Join(base, "j"), unreleased: true}); err == nil || !strings.Contains(err.Error(), "a link or a junction") {
		t.Fatalf("a junction was served as the root: %v", err)
	}
}

// §5.2 on Windows: a regular file shows as 0644, 0444 with the read-only attribute, and 0755 when
// git's index records it as 100755; a directory as 0755. A create's exec bits are dropped; a chmod
// that changes the exec bit is EPERM, not a silent success; the owner's write bit is the read-only
// attribute. Everything shows as owned by 0:0, whatever the runner's user (E41 refuses chown).
func TestMountWindowsModes(t *testing.T) {
	root := t.TempDir()
	gitIn(t, root, "init", "-q")
	put(t, root, "run.sh", "#!/bin/sh\n")
	put(t, root, "plain.txt", "plain")
	put(t, root, "ro.txt", "ro")
	mkdir(t, root, "dir")
	gitIn(t, root, "add", "run.sh", "plain.txt")
	gitIn(t, root, "update-index", "--chmod=+x", "run.sh")
	mustOK(t, os.Chmod(filepath.Join(root, "ro.txt"), 0444))
	t.Cleanup(func() { os.Chmod(filepath.Join(root, "ro.txt"), 0644) })
	d := daemon(t, Config{Root: root})
	mode := func(name string) uint32 {
		t.Helper()
		return d.ask(OpGetattr, RequestBody{Path: Path{name}}, OK).Attrs.Mode
	}
	for name, want := range map[string]uint32{"run.sh": 0o100755, "plain.txt": 0o100644, "ro.txt": 0o100444, "dir": 0o040755} {
		if got := mode(name); got != want {
			t.Errorf("%s shows %o, want %o", name, got, want)
		}
	}
	if got := d.ask(OpCreate, RequestBody{Name: "made", Mode: 0755}, OK).Attrs.Mode; got != 0o100644 {
		t.Errorf("a create kept its exec bits: %o", got)
	}
	if got := d.ask(OpMkdir, RequestBody{Name: "made-dir", Mode: 0700}, OK).Attrs.Mode; got != 0o040755 {
		t.Errorf("a directory shows %o", got)
	}
	setMode := func(name string, m uint32, want Errno) {
		t.Helper()
		d.ask(OpSetattr, RequestBody{Path: Path{name}, Valid: SetattrMode, SetMode: m}, want)
	}
	setMode("plain.txt", 0755, EPERM) // only the exec bit would change
	setMode("plain.txt", 0700, EPERM)
	setMode("run.sh", 0644, EPERM)
	setMode("run.sh", 0755, OK)
	setMode("plain.txt", 0600, OK) // group and other bits have no Windows meaning
	setMode("dir", 0700, OK)
	if mode("plain.txt") != 0o100644 || mode("run.sh") != 0o100755 {
		t.Fatal("a mode changed that Windows cannot hold")
	}
	setMode("ro.txt", 0644, OK) // the owner's write bit clears the read-only attribute
	if st, err := os.Stat(filepath.Join(root, "ro.txt")); err != nil || st.Mode().Perm() != 0666 {
		t.Fatalf("the read-only attribute stayed: %v %v", st.Mode(), err)
	}
	if mode("ro.txt") != 0o100644 {
		t.Fatal("a cleared read-only attribute still shows 0444")
	}
	// A read-only file is not written (as a 0444 file on Linux is not, for its owner).
	mustOK(t, os.Chmod(filepath.Join(root, "ro.txt"), 0444))
	d.ask(OpWrite, RequestBody{Path: Path{"ro.txt"}, Data: []byte("x")}, EACCES)
	// The index is read again when it changes.
	gitIn(t, root, "update-index", "--chmod=-x", "run.sh")
	deadline := time.Now().Add(3 * time.Second)
	for mode("run.sh") != 0o100644 {
		if time.Now().After(deadline) {
			t.Fatal("a changed index was not read again")
		}
		time.Sleep(50 * time.Millisecond)
	}
	// Times are applied as given, at NTFS's 100 ns (§5.3).
	const mtime = 1_700_000_000_123_456_789
	d.ask(OpSetattr, RequestBody{Path: Path{"plain.txt"}, Valid: SetattrMtime, MtimeKind: TimeValue, Mtime: mtime}, OK)
	if st, err := os.Stat(filepath.Join(root, "plain.txt")); err != nil || st.ModTime().UnixNano() != mtime/100*100 {
		t.Fatalf("mtime %v %v", st.ModTime().UnixNano(), err)
	}
	if a := d.ask(OpGetattr, RequestBody{Path: Path{"plain.txt"}}, OK).Attrs; a.Mtime != mtime/100*100 || a.Ctime == 0 {
		t.Fatalf("attributes %+v", a)
	}
	for _, op := range []uint32{SetattrMode} {
		d.ask(OpSetattr, RequestBody{Valid: op, SetMode: 0755}, EPERM) // E41: the root
	}
}

// holdOpen opens a file as another program on the runner would: share is what it lets others do.
func holdOpen(t *testing.T, path string, share uint32) windows.Handle {
	t.Helper()
	p, err := windows.UTF16PtrFromString(path)
	mustOK(t, err)
	h, err := windows.CreateFile(p, windows.GENERIC_READ|windows.GENERIC_WRITE, share, nil, windows.OPEN_EXISTING, 0, 0)
	mustOK(t, err)
	return h
}

// §5.5: no long-lived handles; a file held without sharing is tried 3 more times, 50 ms apart,
// then EBUSY; unlink of an open file is a POSIX delete (the name goes at once); rename over an
// open file works when its holder shares delete, and is EBUSY otherwise; RENAME_NOREPLACE is
// ReplaceIfExists = false, RENAME_EXCHANGE and RENAME_WHITEOUT are EINVAL.
func TestMountWindowsShareModes(t *testing.T) {
	root := t.TempDir()
	d := daemon(t, Config{Root: root})
	path := func(name string) string { return filepath.Join(root, name) }
	gone := func(name string) bool {
		_, err := os.Lstat(path(name))
		return errors.Is(err, os.ErrNotExist)
	}

	t.Run("open-holds-nothing", func(t *testing.T) {
		put(t, root, "free", "free")
		d.ask(OpOpen, RequestBody{Path: Path{"free"}}, OK)
		d.ask(OpRead, RequestBody{Path: Path{"free"}, Size: 4}, OK)
		h := holdOpen(t, path("free"), 0) // a program asking for the file alone still gets it
		windows.CloseHandle(h)
	})
	t.Run("sharing-violation", func(t *testing.T) {
		put(t, root, "held", "held")
		h := holdOpen(t, path("held"), 0)
		for _, op := range []uint16{OpRead, OpWrite} {
			start := time.Now()
			d.ask(op, RequestBody{Path: Path{"held"}, Data: []byte("x"), Size: 4}, EBUSY)
			if waited := time.Since(start); waited < sharingRetries*sharingPause {
				t.Fatalf("EBUSY after %v, before 3 tries 50 ms apart", waited)
			}
		}
		d.ask(OpUnlink, RequestBody{Name: "held"}, EBUSY)
		windows.CloseHandle(h)
		d.ask(OpWrite, RequestBody{Path: Path{"held"}, Data: []byte("x")}, OK)
	})
	t.Run("released-while-retrying", func(t *testing.T) {
		put(t, root, "brief", "brief")
		h := holdOpen(t, path("brief"), 0)
		go func() { time.Sleep(70 * time.Millisecond); windows.CloseHandle(h) }() // a scanner's brief hold
		d.ask(OpWrite, RequestBody{Path: Path{"brief"}, Data: []byte("x")}, OK)
	})
	t.Run("posix-delete", func(t *testing.T) {
		put(t, root, "open", "contents")
		h := holdOpen(t, path("open"), windows.FILE_SHARE_READ|windows.FILE_SHARE_WRITE|windows.FILE_SHARE_DELETE)
		defer windows.CloseHandle(h)
		d.ask(OpUnlink, RequestBody{Name: "open"}, OK)
		if !gone("open") {
			t.Fatal("the name stayed while the file was open")
		}
		put(t, root, "open", "new") // the name is free again at once, as on Linux
		buf := make([]byte, 8)
		var n uint32
		mustOK(t, windows.ReadFile(h, buf, &n, nil))
		if string(buf[:n]) != "contents" {
			t.Fatalf("the holder lost its file: %q", buf[:n])
		}
	})
	t.Run("posix-rename-over-open", func(t *testing.T) {
		put(t, root, "src", "source")
		put(t, root, "dst", "target")
		h := holdOpen(t, path("dst"), windows.FILE_SHARE_READ|windows.FILE_SHARE_WRITE|windows.FILE_SHARE_DELETE)
		defer windows.CloseHandle(h)
		d.ask(OpRename, RequestBody{Name: "src", ToName: "dst"}, OK)
		if b, err := os.ReadFile(path("dst")); err != nil || string(b) != "source" || !gone("src") {
			t.Fatalf("rename over an open file: %q %v", b, err)
		}
	})
	t.Run("rename-over-held", func(t *testing.T) {
		put(t, root, "src2", "source")
		put(t, root, "dst2", "target")
		h := holdOpen(t, path("dst2"), windows.FILE_SHARE_READ|windows.FILE_SHARE_WRITE)
		start := time.Now()
		d.ask(OpRename, RequestBody{Name: "src2", ToName: "dst2"}, EBUSY)
		if time.Since(start) < sharingRetries*sharingPause {
			t.Fatal("EBUSY without the retries")
		}
		windows.CloseHandle(h)
		if b, _ := os.ReadFile(path("dst2")); string(b) != "target" || gone("src2") {
			t.Fatal("a refused rename moved something")
		}
		d.ask(OpRename, RequestBody{Name: "src2", ToName: "dst2"}, OK)
	})
	t.Run("rename-flags", func(t *testing.T) {
		put(t, root, "x", "x")
		put(t, root, "y", "y")
		d.ask(OpRename, RequestBody{Name: "x", ToName: "y", Flags: renameExchange}, EINVAL)
		d.ask(OpRename, RequestBody{Name: "x", ToName: "y", Flags: 4}, EINVAL) // RENAME_WHITEOUT
		d.ask(OpRename, RequestBody{Name: "x", ToName: "y", Flags: renameNoReplace}, EEXIST)
		d.ask(OpRename, RequestBody{Name: "x", ToName: "z", Flags: renameNoReplace}, OK)
		if b, _ := os.ReadFile(path("y")); string(b) != "y" || !gone("x") {
			t.Fatal("rename flags applied wrongly")
		}
		// A rename that only changes case works (§5.6), and creating Foo beside foo is EEXIST.
		d.ask(OpRename, RequestBody{Name: "z", ToName: "Z"}, OK)
		entries := d.ask(OpListdir, RequestBody{}, OK).Entries
		names := map[string]bool{}
		for _, e := range entries {
			names[e.Name] = true
		}
		if !names["Z"] || names["z"] {
			t.Fatal("a case-only rename did not take")
		}
		d.ask(OpCreate, RequestBody{Name: "Y", Mode: 0644, Exclusive: true}, EEXIST)
	})
	t.Run("rmdir-posix", func(t *testing.T) {
		mkdir(t, root, "full/child")
		d.ask(OpRmdir, RequestBody{Name: "full"}, ENOTEMPTY)
		d.ask(OpRmdir, RequestBody{Parent: Path{"full"}, Name: "child"}, OK)
		d.ask(OpRmdir, RequestBody{Name: "full"}, OK)
		if !gone("full") {
			t.Fatal("rmdir left the directory")
		}
	})
	t.Run("fsync", func(t *testing.T) {
		put(t, root, "synced", "s")
		d.ask(OpFsync, RequestBody{Path: Path{"synced"}}, OK)
		d.ask(OpFsyncdir, RequestBody{}, OK)
	})
	t.Run("symlink", func(t *testing.T) {
		d.ask(OpSymlink, RequestBody{Name: "s", Target: "synced"}, EPERM)
		if !gone("s") {
			t.Fatal("a symlink was made")
		}
	})
}
