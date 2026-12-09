package main

import (
	"bytes"
	"encoding/binary"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"sort"
	"strings"
	"testing"

	"golang.org/x/sys/unix"
)

func writeFile(t *testing.T, path, content string, mode uint32) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(content), 0o600); err != nil {
		t.Fatal(err)
	}
	chmod(t, path, mode)
}

// chmod sets raw mode bits: os.Chmod would drop set-user-ID and sticky given as octal, and creation is under the umask.
func chmod(t *testing.T, path string, mode uint32) {
	t.Helper()
	if err := unix.Chmod(path, mode); err != nil {
		t.Fatal(err)
	}
}

// fakeMountinfo writes a mountinfo(5) file listing the given mount points with their types.
func fakeMountinfo(t *testing.T, mounts ...[2]string) string {
	t.Helper()
	var b strings.Builder
	b.WriteString("20 1 0:20 / / rw,relatime - overlay overlay rw\n")
	for i, m := range mounts {
		point := strings.ReplaceAll(m[0], " ", `\040`)
		fmt.Fprintf(&b, "%d 20 0:%d / %s rw,relatime shared:1 - %s none rw\n", 30+i, 30+i, point, m[1])
	}
	p := filepath.Join(t.TempDir(), "mountinfo")
	if err := os.WriteFile(p, []byte(b.String()), 0o644); err != nil {
		t.Fatal(err)
	}
	return p
}

func lstat(t *testing.T, p string) unix.Stat_t {
	t.Helper()
	var st unix.Stat_t
	if err := unix.Lstat(p, &st); err != nil {
		t.Fatal(err)
	}
	return st
}

func exists(p string) bool {
	_, err := os.Lstat(p)
	return err == nil
}

// The unpack Pod's layout, with src standing in for /: the PVC at /pvc (target /pvc/rootfs), the emptyDir with this
// binary at /orbit-bin, an image VOLUME at /var/lib/vol and gVisor's tmpfs at /tmp, and the kernel's and kubelet's
// mounts. Everything but the fixed skip list is copied, the separate mounts' content included.
func TestUnpackCopiesEverythingButTheSkipList(t *testing.T) {
	src := filepath.Join(t.TempDir(), "src")
	writeFile(t, src+"/topfile", "top-level file\n", 0o640)
	writeFile(t, src+"/newtop/inner/f", "in a new top-level directory\n", 0o600)
	writeFile(t, src+"/hl-a", "three names, one inode\n", 0o644)
	writeFile(t, src+"/usr/bin/su", "set-user-ID\n", 0o4755)
	writeFile(t, src+"/var/lib/vol/seed", "volume content\n", 0o644)
	writeFile(t, src+"/var/lib/vol/sub dir/deep", "deeper\n", 0o644)
	writeFile(t, src+"/tmp/in-tmp", "tmp content\n", 0o644)
	writeFile(t, src+"/etc/passwd", "root:x:0:0::/root:/bin/sh\n", 0o644)
	for _, p := range []string{"/proc/1/status", "/sys/kernel/x", "/dev/null-ish", "/dev/termination-log",
		"/etc/hosts", "/etc/resolv.conf", "/etc/hostname", "/pvc/other", "/orbit-bin/init"} {
		writeFile(t, src+p, "must not be copied\n", 0o644)
	}
	for _, l := range [][2]string{{"/hl-a", "/hl-b"}, {"/hl-a", "/usr/hl-c"}} {
		if err := os.Link(src+l[0], src+l[1]); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.Symlink("/newtop/inner/f", src+"/link-abs"); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink("../topfile", src+"/usr/link-rel"); err != nil {
		t.Fatal(err)
	}
	if err := unix.Mkfifo(src+"/fifo", 0o600); err != nil {
		t.Fatal(err)
	}
	chmod(t, src+"/fifo", 0o620)
	chmod(t, src+"/tmp", 0o1777)
	chmod(t, src+"/var/lib/vol", 0o1777)
	if os.Getuid() == 0 {
		if err := os.Lchown(src+"/var/lib/vol", 999, 999); err != nil {
			t.Fatal(err)
		}
		if err := os.Lchown(src+"/topfile", 1234, 5678); err != nil {
			t.Fatal(err)
		}
		if err := os.Lchown(src+"/link-abs", 42, 43); err != nil {
			t.Fatal(err)
		}
	}
	mi := fakeMountinfo(t,
		[2]string{src + "/proc", "proc"}, [2]string{src + "/sys", "sysfs"}, [2]string{src + "/dev", "tmpfs"},
		[2]string{src + "/etc/hosts", "ext4"}, [2]string{src + "/etc/resolv.conf", "ext4"},
		[2]string{src + "/etc/hostname", "ext4"}, [2]string{src + "/pvc", "xfs"}, [2]string{src + "/orbit-bin", "tmpfs"},
		[2]string{src + "/var/lib/vol", "9p"}, [2]string{src + "/tmp", "tmpfs"},
		[2]string{src + "/var/lib/vol/sub dir", "9p"},
	)
	to := src + "/pvc/rootfs"
	rep, err := unpack(unpackOptions{src: src, to: to, mountinfo: mi, exe: src + "/orbit-bin/init"})
	if err != nil {
		t.Fatal(err)
	}

	for p, want := range map[string]string{
		"/topfile": "top-level file\n", "/newtop/inner/f": "in a new top-level directory\n",
		"/var/lib/vol/seed": "volume content\n", "/var/lib/vol/sub dir/deep": "deeper\n",
		"/tmp/in-tmp": "tmp content\n", "/etc/passwd": "root:x:0:0::/root:/bin/sh\n", "/hl-b": "three names, one inode\n",
	} {
		got, err := os.ReadFile(to + p)
		if err != nil || string(got) != want {
			t.Errorf("%s: got %q, %v; want %q", p, got, err, want)
		}
	}
	for _, p := range []string{"/proc", "/sys", "/dev", "/etc/hosts", "/etc/resolv.conf", "/etc/hostname", "/pvc", "/orbit-bin"} {
		if exists(to + p) {
			t.Errorf("%s was copied; it is on the skip list", p)
		}
	}
	if exists(to + ".unpacking") {
		t.Error("the staging directory is left behind")
	}

	// Hard links: one inode, three names.
	a, b, c := lstat(t, to+"/hl-a"), lstat(t, to+"/hl-b"), lstat(t, to+"/usr/hl-c")
	if a.Ino != b.Ino || a.Ino != c.Ino || a.Nlink != 3 {
		t.Errorf("hard links not kept: inodes %d %d %d, nlink %d", a.Ino, b.Ino, c.Ino, a.Nlink)
	}
	if rep.HardLinks != 2 {
		t.Errorf("hardLinks = %d, want 2", rep.HardLinks)
	}
	// Symlinks as they were, absolute and relative.
	for p, want := range map[string]string{"/link-abs": "/newtop/inner/f", "/usr/link-rel": "../topfile"} {
		if got, err := os.Readlink(to + p); err != nil || got != want {
			t.Errorf("%s -> %q, %v; want %q", p, got, err, want)
		}
	}
	// Modes, set-user-ID and sticky bits included, and the fifo.
	for p, want := range map[string]uint32{"/topfile": 0o640, "/usr/bin/su": 0o4755, "/tmp": 0o1777,
		"/var/lib/vol": 0o1777, "/newtop/inner/f": 0o600, "/fifo": 0o620} {
		if got := lstat(t, to+p).Mode & 0o7777; got != want {
			t.Errorf("%s mode %o, want %o", p, got, want)
		}
	}
	if lstat(t, to+"/fifo").Mode&unix.S_IFMT != unix.S_IFIFO {
		t.Error("/fifo is not a fifo")
	}
	if os.Getuid() == 0 {
		for p, want := range map[string][2]uint32{"/topfile": {1234, 5678}, "/var/lib/vol": {999, 999}, "/link-abs": {42, 43}} {
			st := lstat(t, to+p)
			if st.Uid != want[0] || st.Gid != want[1] {
				t.Errorf("%s owner %d:%d, want %d:%d", p, st.Uid, st.Gid, want[0], want[1])
			}
		}
	} else {
		t.Log("not root: owners other than this user were not tested")
	}
	// Times: a file's modification time is kept.
	if s, d := lstat(t, src+"/topfile"), lstat(t, to+"/topfile"); s.Mtim != d.Mtim {
		t.Errorf("mtime %v, want %v", d.Mtim, s.Mtim)
	}

	wantCrossed := []string{src + "/tmp (tmpfs)", src + "/var/lib/vol (9p)", src + "/var/lib/vol/sub dir (9p)"}
	if !reflect.DeepEqual(rep.MountsCrossed, wantCrossed) {
		t.Errorf("mounts crossed %q, want %q", rep.MountsCrossed, wantCrossed)
	}
	var wantSkipped []string
	for _, p := range []string{"/dev", "/etc/hostname", "/etc/hosts", "/etc/resolv.conf", "/orbit-bin", "/proc", "/pvc", "/sys"} {
		wantSkipped = append(wantSkipped, src+p)
	}
	sort.Strings(wantSkipped)
	if !reflect.DeepEqual(rep.Skipped, wantSkipped) {
		t.Errorf("skipped %q, want %q", rep.Skipped, wantSkipped)
	}
	if rep.Fifos != 1 || rep.Symlinks != 2 {
		t.Errorf("fifos %d symlinks %d", rep.Fifos, rep.Symlinks)
	}
}

// A real mount (a tmpfs, as gVisor puts on /tmp) inside the tree is crossed because mountinfo lists it, whatever
// st_dev says.
func TestUnpackCrossesARealMount(t *testing.T) {
	src := filepath.Join(t.TempDir(), "src")
	writeFile(t, src+"/keep", "k\n", 0o644)
	if err := os.MkdirAll(src+"/tmp", 0o755); err != nil {
		t.Fatal(err)
	}
	if err := unix.Mount("tmpfs", src+"/tmp", "tmpfs", 0, "mode=1777"); err != nil {
		t.Skipf("cannot mount a tmpfs here: %v", err)
	}
	t.Cleanup(func() { unix.Unmount(src+"/tmp", unix.MNT_DETACH) })
	writeFile(t, src+"/tmp/on-the-tmpfs", "t\n", 0o644)
	to := filepath.Join(t.TempDir(), "rootfs")
	rep, err := unpack(unpackOptions{src: src, to: to, mountinfo: "/proc/self/mountinfo"})
	if err != nil {
		t.Fatal(err)
	}
	if got, _ := os.ReadFile(to + "/tmp/on-the-tmpfs"); string(got) != "t\n" {
		t.Errorf("the tmpfs's content was not copied: %q", got)
	}
	if !reflect.DeepEqual(rep.MountsCrossed, []string{src + "/tmp (tmpfs)"}) {
		t.Errorf("mounts crossed %q", rep.MountsCrossed)
	}
}

func TestUnpackRefusesAnExistingRootAndReplacesAPartialCopy(t *testing.T) {
	src := filepath.Join(t.TempDir(), "src")
	writeFile(t, src+"/f", "f\n", 0o644)
	mi := fakeMountinfo(t)
	to := filepath.Join(t.TempDir(), "rootfs")
	writeFile(t, to+".unpacking/stale", "from an interrupted unpack\n", 0o644)
	if _, err := unpack(unpackOptions{src: src, to: to, mountinfo: mi}); err != nil {
		t.Fatal(err)
	}
	if exists(to + "/stale") {
		t.Error("an interrupted unpack's file survived")
	}
	if _, err := unpack(unpackOptions{src: src, to: to, mountinfo: mi}); err == nil || !strings.Contains(err.Error(), "already exists") {
		t.Errorf("a second unpack over an existing root: %v", err)
	}
}

// posixACL encodes a POSIX access ACL (system.posix_acl_access): u::rw-, u:1000:r--, g::r--, m::r--, o::r--.
func posixACL() []byte {
	var b bytes.Buffer
	le := binary.LittleEndian
	_ = binary.Write(&b, le, uint32(2))
	for _, e := range []struct {
		tag, perm uint16
		id        uint32
	}{{0x01, 6, 0xffffffff}, {0x02, 4, 1000}, {0x04, 4, 0xffffffff}, {0x10, 4, 0xffffffff}, {0x20, 4, 0xffffffff}} {
		_ = binary.Write(&b, le, e.tag)
		_ = binary.Write(&b, le, e.perm)
		_ = binary.Write(&b, le, e.id)
	}
	return b.Bytes()
}

// security.capability v2 for cap_net_bind_service=ep, as setcap writes it.
var fileCapability = []byte{0x01, 0x00, 0x00, 0x02, 0x00, 0x04, 0x00, 0x00, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0}

var probeXattrs = []struct {
	name string
	val  []byte
}{
	{"user.orbit", []byte("u")},
	{"trusted.orbit", []byte("t")},
	{"security.orbit", []byte("s")},
	{"security.capability", fileCapability},
	{"system.posix_acl_access", posixACL()},
}

// setProbeXattrs sets each probe attribute the source filesystem takes on path, and returns those it took.
func setProbeXattrs(t *testing.T, path string) map[string][]byte {
	t.Helper()
	set := map[string][]byte{}
	for _, x := range probeXattrs {
		if err := unix.Lsetxattr(path, x.name, x.val, 0); err != nil {
			t.Logf("source %s: %s cannot be set here (%s)", filepath.Base(path), x.name, errnoName(err))
			continue
		}
		v, err := getXattr(path, x.name)
		if err != nil {
			t.Fatal(err)
		}
		set[x.name] = v
	}
	return set
}

// gvisorSetxattr refuses what gVisor refused in the spike on XFS over rbd-nbd: everything but user.*.
func gvisorSetxattr(path, attr string, data []byte, flags int) error {
	if strings.HasPrefix(attr, "user.") {
		return unix.Lsetxattr(path, attr, data, flags)
	}
	return unix.ENOTSUP
}

// Under gVisor's rules user.* is kept; security.*, trusted.*, file capabilities and POSIX ACLs are dropped, counted
// by namespace and errno, and the unpack still succeeds.
func TestUnpackKeepsUserXattrsAndCountsWhatGVisorRefuses(t *testing.T) {
	src := filepath.Join(t.TempDir(), "src")
	writeFile(t, src+"/bin/ping", "a binary with a file capability\n", 0o755)
	writeFile(t, src+"/data", "d\n", 0o644)
	set := setProbeXattrs(t, src+"/bin/ping")
	if _, ok := set["user.orbit"]; !ok {
		t.Skip("this filesystem takes no user.* attribute")
	}
	if err := unix.Lsetxattr(src+"/data", "user.second", []byte("2"), 0); err != nil {
		t.Fatal(err)
	}
	to := filepath.Join(t.TempDir(), "rootfs")
	rep, err := unpack(unpackOptions{src: src, to: to, mountinfo: fakeMountinfo(t), lsetxattr: gvisorSetxattr})
	if err != nil {
		t.Fatalf("unpack failed on attributes it cannot write: %v", err)
	}
	if v, err := getXattr(to+"/bin/ping", "user.orbit"); err != nil || string(v) != "u" {
		t.Errorf("user.orbit: %q, %v", v, err)
	}
	if v, err := getXattr(to+"/data", "user.second"); err != nil || string(v) != "2" {
		t.Errorf("user.second: %q, %v", v, err)
	}
	if rep.XattrsKept["user.*"] != 2 {
		t.Errorf("xattrsKept %v, want user.*: 2", rep.XattrsKept)
	}
	want := map[string]int{}
	for name := range set {
		if name == "user.orbit" {
			continue
		}
		want[xattrNamespace(name)+" ENOTSUP"]++
		if _, err := getXattr(to+"/bin/ping", name); err == nil {
			t.Errorf("%s is on the copy; gVisor would not have written it", name)
		}
	}
	if !reflect.DeepEqual(rep.XattrsDropped, want) {
		t.Errorf("xattrsDropped %v, want %v", rep.XattrsDropped, want)
	}
	// As root on a filesystem that takes them (not gVisor's, where the source cannot hold them either), a file
	// capability and a trusted.* attribute must be among the dropped.
	for name, key := range map[string]string{"security.capability": "security.capability ENOTSUP", "trusted.orbit": "trusted.* ENOTSUP"} {
		if _, ok := set[name]; ok && rep.XattrsDropped[key] != 1 {
			t.Errorf("%s not counted: %v", key, rep.XattrsDropped)
		}
	}
	if _, ok := set["system.posix_acl_access"]; ok && rep.XattrsDropped["system.* ENOTSUP"] != 1 {
		t.Errorf("the POSIX ACL not counted: %v", rep.XattrsDropped)
	}
}

// The same copy with this filesystem's own setxattr: every attribute the source took is either on the copy and
// counted kept, or absent and counted dropped. Run on the sandbox's PVC under gVisor, the log is the answer for
// each namespace, POSIX ACLs (system.*) included.
func TestUnpackXattrsOnThisFilesystem(t *testing.T) {
	src := filepath.Join(t.TempDir(), "src")
	writeFile(t, src+"/f", "f\n", 0o755)
	set := setProbeXattrs(t, src+"/f")
	to := filepath.Join(t.TempDir(), "rootfs")
	rep, err := unpack(unpackOptions{src: src, to: to, mountinfo: fakeMountinfo(t)})
	if err != nil {
		t.Fatalf("unpack: %v", err)
	}
	kept, dropped := 0, 0
	for _, x := range probeXattrs {
		v, ok := set[x.name]
		if !ok {
			continue
		}
		got, err := getXattr(to+"/f", x.name)
		switch {
		case err == nil && bytes.Equal(got, v):
			kept++
			t.Logf("copy: %s kept", x.name)
		case errors.Is(err, unix.ENODATA):
			dropped++
			t.Logf("copy: %s dropped (%v)", x.name, rep.XattrsDropped)
		default:
			t.Errorf("copy: %s neither kept nor dropped: %q, %v", x.name, got, err)
		}
	}
	nKept, nDropped := 0, 0
	for _, n := range rep.XattrsKept {
		nKept += n
	}
	for _, n := range rep.XattrsDropped {
		nDropped += n
	}
	if nKept != kept || nDropped != dropped {
		t.Errorf("report kept %d dropped %d; the copy shows kept %d dropped %d", nKept, nDropped, kept, dropped)
	}
	t.Logf("report: kept %v dropped %v", rep.XattrsKept, rep.XattrsDropped)
}

func TestReadMountsUnescapesAndFindsTypes(t *testing.T) {
	p := filepath.Join(t.TempDir(), "mi")
	content := "20 1 0:20 / / rw - overlay overlay rw\n" +
		"21 20 0:21 / /var/lib/my\\040vol rw shared:3 master:1 - 9p none rw\n" +
		"22 20 0:22 / /tmp rw - tmpfs tmpfs rw\n"
	if err := os.WriteFile(p, []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
	got, err := readMounts(p)
	if err != nil {
		t.Fatal(err)
	}
	want := []mountEntry{{"/", "overlay"}, {"/var/lib/my vol", "9p"}, {"/tmp", "tmpfs"}}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("got %v, want %v", got, want)
	}
	if m := mountOf(got, "/var/lib/my vol/x"); m != "/var/lib/my vol" {
		t.Errorf("mountOf = %q", m)
	}
	if m := mountOf(got, "/var/lib/my volume"); m != "/" {
		t.Errorf("mountOf a sibling = %q", m)
	}
}
