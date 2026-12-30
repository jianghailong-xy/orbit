package main

import (
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"golang.org/x/sys/unix"
)

const (
	releaseA = "releases/00000000-0000-0000-0000-00000000000a"
	releaseB = "releases/00000000-0000-0000-0000-00000000000b"
	releaseC = "releases/00000000-0000-0000-0000-00000000000c"
)

func testVolume(t *testing.T, vol string, args ...string) *serviceVolume {
	t.Helper()
	v, rest, err := parseServiceVolume(vol, args)
	if err != nil || len(rest) > 0 {
		t.Fatalf("parse %v: %v, left over %v", args, err, rest)
	}
	return v
}

// image is an unpack that writes these files, as a release's own filesystem.
func image(t *testing.T, files map[string]string) func(string) error {
	return func(to string) error {
		if err := os.Mkdir(to, 0o755); err != nil {
			return err
		}
		for name, content := range files {
			writeFile(t, filepath.Join(to, name), content, 0o644)
		}
		return nil
	}
}

func contents(t *testing.T, path string) string {
	t.Helper()
	b, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return "(none)"
	}
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

func TestServiceVolumeKeepsFoldersAndOnePreviousReleaseAcrossDeploys(t *testing.T) {
	vol := t.TempDir()
	keep := []string{"--folder", "uploads=/app/uploads", "--folder", "cache=/var/cache/app"}
	first := testVolume(t, vol, append([]string{"--root", releaseA}, keep...)...)
	if err := first.populate(image(t, map[string]string{"app/main": "v1", "app/uploads/seed": "from the image"})); err != nil {
		t.Fatal(err)
	}
	upload := filepath.Join(vol, "data/uploads/seed")
	if got := contents(t, upload); got != "from the image" {
		t.Fatalf("a new App's folder starts with the release's own files: got %q", got)
	}
	if fi, err := os.Stat(filepath.Join(vol, "data/cache")); err != nil || !fi.IsDir() {
		t.Fatalf("a folder no release has files for is made empty: %v", err)
	}

	writeFile(t, upload, "written by the App", 0o600)
	second := testVolume(t, vol, append([]string{"--root", releaseB, "--previous-root", releaseA}, keep...)...)
	v2 := image(t, map[string]string{"app/main": "v2", "app/uploads/seed": "a newer seed"})
	// Run twice: the first answer was lost.
	for range 2 {
		if err := second.populate(v2); err != nil {
			t.Fatal(err)
		}
		v2 = func(string) error { return errors.New("a release already unpacked is not unpacked again") }
	}
	if got := contents(t, upload); got != "written by the App" {
		t.Fatalf("a deploy changed a kept folder: %q", got)
	}
	if got := contents(t, filepath.Join(vol, releaseA, "app/main")); got != "v1" {
		t.Fatalf("the previous release is kept: %q", got)
	}

	third := testVolume(t, vol, "--root", releaseC, "--previous-root", releaseB)
	if err := third.populate(image(t, map[string]string{"app/main": "v3"})); err != nil {
		t.Fatal(err)
	}
	if got := third.roots(); !reflect.DeepEqual(got, []string{releaseB, releaseC}) {
		t.Fatalf("one previous release is kept: %v", got)
	}
	if got := contents(t, upload); got != "written by the App" {
		t.Fatalf("a folder left out of a deploy keeps its data: %q", got)
	}
}

func TestServiceVolumeFillsAFolderOnceFromTheRunningRelease(t *testing.T) {
	vol := t.TempDir()
	// A service from before this layout: one rootfs, and no data area until a folder is listed.
	writeFile(t, filepath.Join(vol, "rootfs/app/uploads/photo"), "written before folders existed", 0o640)
	writeFile(t, filepath.Join(vol, "rootfs/app/main"), "legacy", 0o755)
	if err := os.MkdirAll(filepath.Join(vol, "rootfs/app/empty"), 0o755); err != nil {
		t.Fatal(err)
	}
	inode := lstat(t, filepath.Join(vol, "rootfs/app/uploads/photo")).Ino
	v := testVolume(t, vol, "--root", releaseA, "--previous-root", "rootfs", "--folder", "uploads=/app/uploads", "--folder", "empty=/app/empty")
	own := image(t, map[string]string{"app/uploads/photo": "the new release's own", "app/empty/seed": "the new release's own"})
	if err := v.populate(own); err != nil {
		t.Fatal(err)
	}
	if got := contents(t, filepath.Join(vol, "data/uploads/photo")); got != "written before folders existed" {
		t.Fatalf("the running release's files come first: %q", got)
	}
	if st := lstat(t, filepath.Join(vol, "data/uploads/photo")); st.Ino != inode || st.Mode&0o777 != 0o640 {
		t.Fatalf("the files are moved as they are, not copied: %+v", st)
	}
	if got := contents(t, filepath.Join(vol, "data/empty/seed")); got != "the new release's own" {
		t.Fatalf("an empty folder in the running release gives way to the new release's files: %q", got)
	}
	if got := contents(t, filepath.Join(vol, "rootfs/app/main")); got != "legacy" {
		t.Fatalf("the legacy root stays where it is while it is kept: %q", got)
	}
}

func TestServiceVolumeResumesAtEveryPoint(t *testing.T) {
	// The previous root is being removed for room when the Pod dies. The next try must not count it as whole.
	vol := t.TempDir()
	writeFile(t, filepath.Join(vol, releaseA, "app/uploads/photo"), "kept", 0o644)
	args := []string{"--root", releaseB, "--previous-root", releaseA, "--folder", "uploads=/app/uploads"}
	v := testVolume(t, vol, args...)
	died := errors.New("the Pod died")
	if err := v.populate(func(to string) error {
		writeFile(t, filepath.Join(to+".unpacking", "app/partial"), "half", 0o644)
		if err := os.Rename(filepath.Join(vol, releaseA), filepath.Join(vol, releaseA+".removing")); err != nil {
			t.Fatal(err)
		}
		return died
	}); !errors.Is(err, died) {
		t.Fatal(err)
	}
	if got := v.roots(); len(got) != 0 {
		t.Fatalf("neither a partial release nor a half removed one is whole: %v", got)
	}
	if err := testVolume(t, vol, args...).populate(image(t, map[string]string{"app/main": "v2"})); err != nil {
		t.Fatal(err)
	}
	if got := v.roots(); !reflect.DeepEqual(got, []string{releaseB}) {
		t.Fatalf("roots after the second try: %v", got)
	}
	if got := contents(t, filepath.Join(vol, "data/uploads/photo")); got != "kept" {
		t.Fatalf("the folder filled before the Pod died: %q", got)
	}
	for _, name := range []string{releaseA + ".removing", releaseB + ".unpacking"} {
		if exists(filepath.Join(vol, name)) {
			t.Fatalf("%s is left over", name)
		}
	}
}

func TestServiceVolumeDropsThePreviousReleaseOnlyAfterItsFoldersAreFilled(t *testing.T) {
	vol := t.TempDir()
	writeFile(t, filepath.Join(vol, releaseA, "app/uploads/photo"), "kept", 0o644)
	v := testVolume(t, vol, "--root", releaseB, "--previous-root", releaseA, "--drop-previous", "--folder", "uploads=/app/uploads")
	if err := v.populate(func(to string) error {
		if exists(filepath.Join(vol, releaseA)) {
			t.Error("the previous release still takes the room the new one needs")
		}
		return image(t, map[string]string{"app/main": "v2"})(to)
	}); err != nil {
		t.Fatal(err)
	}
	if got := contents(t, filepath.Join(vol, "data/uploads/photo")); got != "kept" {
		t.Fatalf("the folder: %q", got)
	}
}

func TestServiceVolumeRefusesAFolderBehindASymbolicLink(t *testing.T) {
	outside := t.TempDir()
	writeFile(t, filepath.Join(outside, "secret"), "outside the root", 0o600)
	for name, plant := range map[string]func(root string) error{
		"the folder itself": func(root string) error { return os.Symlink(outside, filepath.Join(root, "app/uploads")) },
		"a parent":          func(root string) error { return os.Symlink("../../..", filepath.Join(root, "app/uploads")) },
		"a file":            func(root string) error { return os.WriteFile(filepath.Join(root, "app/uploads"), nil, 0o644) },
	} {
		path := "/app/uploads"
		if name == "a parent" {
			path = "/app/uploads/deep"
		}
		for _, where := range []string{"the running release", "the new release"} {
			vol := t.TempDir()
			for _, root := range []string{releaseA, "new"} {
				if err := os.MkdirAll(filepath.Join(vol, root, "app"), 0o755); err != nil {
					t.Fatal(err)
				}
			}
			planted := filepath.Join(vol, releaseA)
			if where == "the new release" {
				planted = filepath.Join(vol, "new")
			}
			if err := plant(planted); err != nil {
				t.Fatal(err)
			}
			v := testVolume(t, vol, "--root", releaseB, "--previous-root", releaseA, "--folder", "uploads="+path)
			err := v.populate(func(to string) error { return os.Rename(filepath.Join(vol, "new"), to) })
			if !errors.Is(err, errFolderRefused) || !strings.HasPrefix(err.Error(), "FOLDER_REFUSED: uploads ("+path+")") {
				t.Fatalf("%s in %s: got %v", name, where, err)
			}
			if exists(filepath.Join(vol, "data/uploads")) {
				t.Fatalf("%s in %s: the folder was filled", name, where)
			}
		}
	}
	if got := contents(t, filepath.Join(outside, "secret")); got != "outside the root" {
		t.Fatalf("a file outside the root changed: %q", got)
	}
}

func TestParseServiceVolumeRefusesWhatTheSupervisorMounts(t *testing.T) {
	for _, args := range [][]string{
		{"--root", "releases/../data"}, {"--root", "/etc"}, {"--root", "data"}, {"--previous-root", releaseA},
		{"--folder", "uploads=/app"}, // no root
		{"--root", releaseA, "--folder", "../x=/app"}, {"--root", releaseA, "--folder", "uploads"},
		{"--root", releaseA, "--folder", "uploads=/"}, {"--root", releaseA, "--folder", "uploads=app"},
		{"--root", releaseA, "--folder", "uploads=/app/../etc"}, {"--root", releaseA, "--folder", "uploads=/app/"},
		{"--root", releaseA, "--folder", "uploads=/proc"}, {"--root", releaseA, "--folder", "uploads=/sys/fs"},
		{"--root", releaseA, "--folder", "uploads=/dev/shm"}, {"--root", releaseA, "--folder", "uploads=/run/app"},
		{"--root", releaseA, "--folder", "uploads=/.orbit/vol"},
	} {
		if v, _, err := parseServiceVolume("/vol", args); err == nil {
			t.Errorf("%v was accepted: %+v", args, v)
		}
	}
	// A sandbox's serve has none of these arguments and keeps its one root.
	v, rest, err := parseServiceVolume("/vol", []string{"--probe", "10.0.0.1:443"})
	if err != nil || v.root != "" || !reflect.DeepEqual(rest, []string{"--probe", "10.0.0.1:443"}) {
		t.Fatalf("a sandbox's arguments: %+v, %v, %v", v, rest, err)
	}
}

func TestServiceVolumeMountsFoldersAtTheirPaths(t *testing.T) {
	if os.Geteuid() != 0 {
		t.Skip("needs root to mount")
	}
	vol := t.TempDir()
	v := testVolume(t, vol, "--root", releaseA, "--folder", "uploads=/app/uploads", "--folder", "new=/srv/made/here")
	if err := v.populate(image(t, map[string]string{"app/main": "v1"})); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		for _, f := range v.folders {
			_ = unix.Unmount(filepath.Join(v.rootfs(), f.path), unix.MNT_DETACH)
		}
	})
	if err := v.mountFolders(); err != nil {
		t.Fatal(err)
	}
	writeFile(t, filepath.Join(v.rootfs(), "app/uploads/photo"), "through the mount", 0o644)
	writeFile(t, filepath.Join(v.rootfs(), "srv/made/here/x"), "through the other mount", 0o644)
	if got := contents(t, filepath.Join(vol, "data/uploads/photo")); got != "through the mount" {
		t.Fatalf("the App's write did not reach the data area: %q", got)
	}
	if got := contents(t, filepath.Join(vol, "data/new/x")); got != "through the other mount" {
		t.Fatalf("each folder has a directory of its own: %q", got)
	}

	missing := testVolume(t, vol, "--root", releaseA, "--folder", "gone=/app/gone")
	if err := missing.mountFolders(); err == nil || !strings.HasPrefix(err.Error(), "FOLDER_MISSING") {
		t.Fatalf("a missing folder must stop the start, not begin empty: %v", err)
	}
}

func TestImportReleaseReadsAPromotedSandbox(t *testing.T) {
	if os.Geteuid() != 0 {
		t.Skip("needs root to chroot")
	}
	src := t.TempDir()
	writeFile(t, filepath.Join(src, "app/main"), "promoted", 0o755)
	writeFile(t, filepath.Join(src, "app/uploads/seed"), "from the sandbox", 0o644)
	vol := t.TempDir()
	writeFile(t, filepath.Join(vol, releaseA, "app/main"), "running", 0o755)
	r, w, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	stdin := os.Stdin
	os.Stdin = r
	defer func() { os.Stdin = stdin }()
	sent := make(chan error, 1)
	go func() {
		cwd, err := os.Open(src)
		if err == nil {
			defer cwd.Close()
			err = tarOutTree(w, src, map[string]bool{})
		}
		w.Close()
		sent <- err
	}()
	v := testVolume(t, vol, "--root", releaseB, "--previous-root", releaseA, "--folder", "uploads=/"+filepath.Base(src)+"/app/uploads")
	if err := v.populate(importServiceTree); err != nil {
		t.Fatal(err)
	}
	if err := <-sent; err != nil {
		t.Fatal(err)
	}
	if got := contents(t, filepath.Join(vol, "data/uploads/seed")); got != "from the sandbox" {
		t.Fatalf("a promoted sandbox's files fill the folder: %q", got)
	}
	if got := v.roots(); !reflect.DeepEqual(got, []string{releaseA, releaseB}) {
		t.Fatalf("roots: %v", got)
	}
}

// The volume of an image that declares /data and /srv/link, the second reached through a symbolic link.
func TestServiceVolumeLeavesOutAnImagesFolderItCannotKeep(t *testing.T) {
	linked := func(t *testing.T, link bool) func(string) error {
		unpack := image(t, map[string]string{"app/main": "v", "data/seed": "from the image", "real/x": "x"})
		return func(to string) error {
			if err := unpack(to); err != nil {
				return err
			}
			if link {
				return os.Symlink("/real", filepath.Join(to, "srv"))
			}
			return os.MkdirAll(filepath.Join(to, "srv/link"), 0o755)
		}
	}
	vol := t.TempDir()
	args := []string{"--image-folder", "data=/data", "--image-folder", "srv-link=/srv/link"}
	first := testVolume(t, vol, append([]string{"--root", releaseA}, args...)...)
	if err := first.populate(linked(t, true)); err != nil {
		t.Fatal(err)
	}
	want := []string{"srv-link (/srv/link): /srv is a symbolic link. List the folder it leads to"}
	if !reflect.DeepEqual(first.skipped, want) {
		t.Fatalf("skipped %q, want %q", first.skipped, want)
	}
	if got := contents(t, filepath.Join(vol, "data/data/seed")); got != "from the image" {
		t.Fatalf("the other folder is kept: got %q", got)
	}
	if _, err := os.Lstat(filepath.Join(vol, "data/srv-link")); !os.IsNotExist(err) {
		t.Fatalf("a folder that was left out has no data: %v", err)
	}
	// Run again after a lost answer: it reports the same.
	again := testVolume(t, vol, append([]string{"--root", releaseA}, args...)...)
	if err := again.populate(func(string) error { return errors.New("unpacked twice") }); err != nil || !reflect.DeepEqual(again.skipped, want) {
		t.Fatalf("again: %v, skipped %q", err, again.skipped)
	}

	// The next version has a real folder there, so it is kept from then on. With data in it, a link is refused: to leave
	// the folder out would look like lost data.
	second := testVolume(t, vol, append([]string{"--root", releaseB, "--previous-root", releaseA}, args...)...)
	if err := second.populate(linked(t, false)); err != nil || len(second.skipped) > 0 {
		t.Fatalf("second: %v, skipped %q", err, second.skipped)
	}
	third := testVolume(t, vol, append([]string{"--root", releaseC, "--previous-root", releaseB}, args...)...)
	if err := third.populate(linked(t, true)); !errors.Is(err, errFolderRefused) {
		t.Fatalf("a folder with data behind a link: %v", err)
	}
}

func TestFolderUsageNamesWhatEachFolderUses(t *testing.T) {
	data := t.TempDir()
	writeFile(t, filepath.Join(data, "big/deep/file"), strings.Repeat("x", 1<<20), 0o644)
	if err := os.Link(filepath.Join(data, "big/deep/file"), filepath.Join(data, "big/again")); err != nil {
		t.Fatal(err)
	}
	writeFile(t, filepath.Join(data, "small/file"), "x", 0o644)
	var u folderUsage
	disk := diskUse{UsedBytes: 2 << 20, TotalBytes: 100 << 20}
	wait := func(disk diskUse) []folderUse {
		t.Helper()
		for range 500 {
			if got := u.read(data, disk); got != nil {
				return got
			}
			time.Sleep(10 * time.Millisecond)
		}
		t.Fatal("the walk did not end")
		return nil
	}
	got := wait(disk)
	if len(got) != 2 || got[0].Name != "big" || got[0].Bytes < 1<<20 || got[0].Bytes >= 2<<20 || got[1].Name != "small" || got[1].Bytes >= 1<<20 {
		t.Fatalf("a hard link is counted once, and each folder by itself: %+v", got)
	}
	// Much more on the disk: the old walk no longer says who has it, and no new one starts at once.
	fuller := diskUse{UsedBytes: 90 << 20, TotalBytes: 100 << 20}
	if got := u.read(data, fuller); got != nil {
		t.Fatalf("stale usage was given: %+v", got)
	}
	u.mu.Lock()
	if u.walking {
		t.Fatal("walks follow one another without a pause")
	}
	u.next = time.Time{}
	u.mu.Unlock()
	writeFile(t, filepath.Join(data, "small/more"), strings.Repeat("x", 4<<20), 0o644)
	if got := wait(fuller); got[1].Bytes < 4<<20 {
		t.Fatalf("the next walk: %+v", got)
	}
}
