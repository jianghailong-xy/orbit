package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"golang.org/x/sys/unix"
)

// The unpack Pod (§4.3): the requested image's container, running only this copier, with the PVC at /target. It
// copies the container's whole / onto the PVC once; every later run chroots into the copy.
//
// Under gVisor st_dev cannot tell filesystems apart (a file on the root overlay reports its layer's device), so
// mounts come from /proc/self/mountinfo, and every one of them is crossed except the fixed skip list: the kernel's
// and the kubelet's own (/proc, /sys, /dev, the files the kubelet writes), the PVC and the emptyDir holding this
// binary. The image's VOLUME paths and /tmp are mounts of their own in the unpack Pod, and their content is copied.

// skippedPaths are never copied: what the kernel and the kubelet provide. Relative to the source root.
var skippedPaths = []string{"/proc", "/sys", "/dev", "/etc/hosts", "/etc/resolv.conf", "/etc/hostname"}

type unpackOptions struct {
	src       string // the tree to copy: / in the unpack Pod
	to        string // the sandbox's root on the PVC; must not exist yet
	mountinfo string // /proc/self/mountinfo
	exe       string // this binary, whose mount (the emptyDir) is skipped
	// lsetxattr writes one extended attribute; tests stand in gVisor's refusals here.
	lsetxattr func(path, attr string, data []byte, flags int) error
}

type unpackReport struct {
	Dirs      int   `json:"dirs"`
	Files     int   `json:"files"`
	Symlinks  int   `json:"symlinks"`
	HardLinks int   `json:"hardLinks"`
	Fifos     int   `json:"fifos"`
	Devices   int   `json:"devicesAndSockets"`
	Bytes     int64 `json:"bytes"`
	// Devices and sockets the sandbox's filesystem would not take, by kind and errno. They never fail the unpack.
	SpecialFilesDropped map[string]int `json:"specialFilesDropped"`
	// Extended attributes written, by namespace ("user.*", "system.*", "security.capability", ...).
	XattrsKept map[string]int `json:"xattrsKept"`
	// Extended attributes that could not be written, by namespace and errno ("security.capability ENOTSUP"). Under
	// gVisor only user.* can be written; the rest are dropped here and never fail the unpack.
	XattrsDropped map[string]int `json:"xattrsDropped"`
	MountsCrossed []string       `json:"mountsCrossed"`
	Skipped       []string       `json:"skipped"`
	Seconds       float64        `json:"seconds"`
}

// errImageTooLarge marks a copy that ran out of space on the PVC.
var errImageTooLarge = errors.New("IMAGE_TOO_LARGE")

func unpackMain(args []string) int {
	to := ""
	replace := false
	for i := 0; i < len(args); i++ {
		switch {
		case args[i] == "--replace":
			replace = true
		case args[i] == "--to" && i+1 < len(args):
			i++
			to = args[i]
		default:
			fmt.Fprintln(os.Stderr, "usage: init unpack --to DIR")
			return 2
		}
	}
	if to == "" || !filepath.IsAbs(to) {
		fmt.Fprintln(os.Stderr, "usage: init unpack --to DIR (an absolute path)")
		return 2
	}
	exe, err := os.Executable()
	if err != nil {
		return fatal(1, "UNPACK_FAILED: cannot find this binary: "+err.Error())
	}
	if replace {
		if err := os.RemoveAll(to); err != nil {
			return fatal(1, "UNPACK_FAILED: cannot remove the previous filesystem")
		}
	}
	rep, err := unpack(unpackOptions{src: "/", to: to, mountinfo: "/proc/self/mountinfo", exe: exe})
	if rep != nil {
		out, _ := json.MarshalIndent(rep, "", "  ")
		fmt.Println(string(out))
	}
	if errors.Is(err, errImageTooLarge) {
		return fatal(3, "IMAGE_TOO_LARGE: the image does not fit on the sandbox's disk: "+err.Error())
	}
	if err != nil {
		return fatal(1, "UNPACK_FAILED: "+err.Error())
	}
	return 0
}

type mountEntry struct{ point, fstype string }

// readMounts parses mountinfo(5): field 5 is the mount point (octal-escaped), the field after "-" the type.
func readMounts(path string) ([]mountEntry, error) {
	b, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	var out []mountEntry
	for _, line := range strings.Split(string(b), "\n") {
		f := strings.Fields(line)
		if len(f) < 7 {
			continue
		}
		m := mountEntry{point: unescapeMount(f[4])}
		for i := 6; i < len(f)-1; i++ {
			if f[i] == "-" {
				m.fstype = f[i+1]
				break
			}
		}
		out = append(out, m)
	}
	return out, nil
}

func unescapeMount(s string) string {
	if !strings.Contains(s, `\`) {
		return s
	}
	var b strings.Builder
	for i := 0; i < len(s); i++ {
		if s[i] == '\\' && i+3 < len(s) && isOctal(s[i+1:i+4]) {
			b.WriteByte((s[i+1]-'0')<<6 | (s[i+2]-'0')<<3 | (s[i+3] - '0'))
			i += 3
			continue
		}
		b.WriteByte(s[i])
	}
	return b.String()
}

func isOctal(s string) bool {
	if len(s) != 3 {
		return false
	}
	for i := 0; i < 3; i++ {
		if s[i] < '0' || s[i] > '7' {
			return false
		}
	}
	return true
}

// mountOf returns the mount point that holds path: the longest mount point that is path or one of its parents.
func mountOf(mounts []mountEntry, path string) string {
	best := ""
	for _, m := range mounts {
		if (path == m.point || m.point == "/" || strings.HasPrefix(path, m.point+"/")) && len(m.point) > len(best) {
			best = m.point
		}
	}
	return best
}

type copier struct {
	opt     unpackOptions
	rep     *unpackReport
	skip    map[string]bool
	mounts  map[string]string // mount point -> type
	links   map[[2]uint64]string
	dirMeta []dirMeta
}

type dirMeta struct {
	path string
	st   unix.Stat_t
}

func unpack(opt unpackOptions) (*unpackReport, error) {
	start := time.Now()
	if opt.lsetxattr == nil {
		opt.lsetxattr = unix.Lsetxattr
	}
	src := filepath.Clean(opt.src)
	to := filepath.Clean(opt.to)
	if _, err := os.Lstat(to); err == nil {
		return nil, fmt.Errorf("%s already exists: this sandbox was unpacked before", to)
	}
	mounts, err := readMounts(opt.mountinfo)
	if err != nil {
		return nil, fmt.Errorf("reading the mount table: %w", err)
	}
	c := &copier{
		opt:    opt,
		rep:    &unpackReport{SpecialFilesDropped: map[string]int{}, XattrsKept: map[string]int{}, XattrsDropped: map[string]int{}},
		skip:   map[string]bool{},
		mounts: map[string]string{},
		links:  map[[2]uint64]string{},
	}
	for _, p := range skippedPaths {
		c.skip[filepath.Join(src, p)] = true
	}
	// The copy is made beside its final name and renamed when complete, so a root exists only once it is whole.
	staging := to + ".unpacking"
	c.skip[to], c.skip[staging] = true, true
	// The PVC and the emptyDir: the mounts holding the target and this binary, unless that is the source's root.
	for _, p := range []string{to, opt.exe} {
		if p == "" {
			continue
		}
		if m := mountOf(mounts, p); m != "" && m != "/" && m != src && strings.HasPrefix(m, src) {
			c.skip[m] = true
		}
	}
	for _, m := range mounts {
		c.mounts[m.point] = m.fstype
	}
	if err := os.RemoveAll(staging); err != nil {
		return nil, fmt.Errorf("removing an earlier partial copy: %w", err)
	}
	if err := c.walk(src, staging); err != nil {
		return c.rep, err
	}
	// Owners, modes and times of directories last, deepest first, so that writing into them cannot change them.
	for i := len(c.dirMeta) - 1; i >= 0; i-- {
		d := c.dirMeta[i]
		if err := c.setMeta(d.path, &d.st); err != nil {
			return c.rep, err
		}
	}
	if err := os.Rename(staging, to); err != nil {
		return c.rep, err
	}
	sort.Strings(c.rep.MountsCrossed)
	sort.Strings(c.rep.Skipped)
	c.rep.Seconds = time.Since(start).Seconds()
	return c.rep, nil
}

func (c *copier) fail(path string, err error) error {
	if errors.Is(err, unix.ENOSPC) || errors.Is(err, unix.EDQUOT) {
		return fmt.Errorf("%w: %s: %v", errImageTooLarge, path, err)
	}
	return fmt.Errorf("%s: %w", path, err)
}

func (c *copier) walk(src, dst string) error {
	var st unix.Stat_t
	if err := unix.Lstat(src, &st); err != nil {
		return c.fail(src, err)
	}
	if fstype, ok := c.mounts[src]; ok && src != filepath.Clean(c.opt.src) {
		c.rep.MountsCrossed = append(c.rep.MountsCrossed, src+" ("+fstype+")")
	}
	switch st.Mode & unix.S_IFMT {
	case unix.S_IFDIR:
		if err := os.Mkdir(dst, 0o700); err != nil {
			return c.fail(dst, err)
		}
		if err := c.copyXattrs(src, dst); err != nil {
			return err
		}
		c.dirMeta = append(c.dirMeta, dirMeta{dst, st})
		c.rep.Dirs++
		ents, err := os.ReadDir(src)
		if err != nil {
			return c.fail(src, err)
		}
		for _, e := range ents {
			child := filepath.Join(src, e.Name())
			if c.skip[child] {
				c.rep.Skipped = append(c.rep.Skipped, child)
				continue
			}
			if err := c.walk(child, filepath.Join(dst, e.Name())); err != nil {
				return err
			}
		}
		return nil
	case unix.S_IFREG:
		key := [2]uint64{st.Dev, st.Ino}
		if st.Nlink > 1 {
			if first, ok := c.links[key]; ok {
				if err := os.Link(first, dst); err != nil {
					return c.fail(dst, err)
				}
				c.rep.HardLinks++
				return nil
			}
			c.links[key] = dst
		}
		if err := copyFileData(src, dst); err != nil {
			return c.fail(dst, err)
		}
		c.rep.Files++
		c.rep.Bytes += st.Size
	case unix.S_IFLNK:
		target, err := os.Readlink(src)
		if err != nil {
			return c.fail(src, err)
		}
		if err := os.Symlink(target, dst); err != nil {
			return c.fail(dst, err)
		}
		c.rep.Symlinks++
	case unix.S_IFIFO, unix.S_IFCHR, unix.S_IFBLK, unix.S_IFSOCK:
		if err := unix.Mknod(dst, st.Mode, int(st.Rdev)); err != nil {
			if errors.Is(err, unix.ENOSPC) || errors.Is(err, unix.EDQUOT) {
				return c.fail(dst, err)
			}
			c.rep.SpecialFilesDropped[specialKind(st.Mode)+" "+errnoName(err)]++
			return nil
		}
		if st.Mode&unix.S_IFMT == unix.S_IFIFO {
			c.rep.Fifos++
		} else {
			c.rep.Devices++
		}
	default:
		return nil
	}
	// Extended attributes after the owner: a chown clears security.capability.
	if err := c.setOwnerMode(dst, &st); err != nil {
		return err
	}
	if err := c.copyXattrs(src, dst); err != nil {
		return err
	}
	return c.setTimes(dst, &st)
}

func specialKind(mode uint32) string {
	switch mode & unix.S_IFMT {
	case unix.S_IFCHR:
		return "char-device"
	case unix.S_IFBLK:
		return "block-device"
	case unix.S_IFSOCK:
		return "socket"
	default:
		return "fifo"
	}
}

func (c *copier) setMeta(dst string, st *unix.Stat_t) error {
	if err := c.setOwnerMode(dst, st); err != nil {
		return err
	}
	return c.setTimes(dst, st)
}

func (c *copier) setOwnerMode(dst string, st *unix.Stat_t) error {
	if err := unix.Lchown(dst, int(st.Uid), int(st.Gid)); err != nil {
		return c.fail(dst, err)
	}
	if st.Mode&unix.S_IFMT != unix.S_IFLNK {
		// After the chown, which clears set-user-ID and set-group-ID.
		if err := unix.Chmod(dst, st.Mode&0o7777); err != nil {
			return c.fail(dst, err)
		}
	}
	return nil
}

func (c *copier) setTimes(dst string, st *unix.Stat_t) error {
	ts := []unix.Timespec{st.Atim, st.Mtim}
	if err := unix.UtimesNanoAt(unix.AT_FDCWD, dst, ts, unix.AT_SYMLINK_NOFOLLOW); err != nil {
		return c.fail(dst, err)
	}
	return nil
}

func copyFileData(src, dst string) error {
	in, err := os.OpenFile(src, os.O_RDONLY|unix.O_NOFOLLOW, 0)
	if err != nil {
		return err
	}
	defer in.Close()
	out, err := os.OpenFile(dst, os.O_CREATE|os.O_EXCL|os.O_WRONLY|unix.O_NOFOLLOW, 0o600)
	if err != nil {
		return err
	}
	if _, err := io.Copy(out, in); err != nil {
		out.Close()
		return err
	}
	return out.Close()
}

// xattrNamespace groups attributes for the report: security.capability (a file capability) on its own, the rest
// by namespace.
func xattrNamespace(name string) string {
	if name == "security.capability" {
		return name
	}
	if i := strings.IndexByte(name, '.'); i > 0 {
		return name[:i] + ".*"
	}
	return name
}

func (c *copier) copyXattrs(src, dst string) error {
	names, err := listXattrs(src)
	if err != nil {
		// A source filesystem without extended attributes has none to copy.
		if errors.Is(err, unix.ENOTSUP) || errors.Is(err, unix.ENODATA) {
			return nil
		}
		return c.fail(src, err)
	}
	for _, name := range names {
		val, err := getXattr(src, name)
		if err != nil {
			if errors.Is(err, unix.ENODATA) || errors.Is(err, unix.ENOTSUP) {
				continue
			}
			return c.fail(src, err)
		}
		if err := c.opt.lsetxattr(dst, name, val, 0); err != nil {
			if errors.Is(err, unix.ENOSPC) || errors.Is(err, unix.EDQUOT) {
				return c.fail(dst, err)
			}
			// What the sandbox's filesystem will not take (under gVisor: everything but user.*) is dropped and
			// counted, never fatal.
			c.rep.XattrsDropped[xattrNamespace(name)+" "+errnoName(err)]++
			continue
		}
		c.rep.XattrsKept[xattrNamespace(name)]++
	}
	return nil
}

func listXattrs(path string) ([]string, error) {
	size, err := unix.Llistxattr(path, nil)
	if err != nil || size == 0 {
		return nil, err
	}
	buf := make([]byte, size)
	n, err := unix.Llistxattr(path, buf)
	if err != nil {
		return nil, err
	}
	var names []string
	for _, name := range strings.Split(string(buf[:n]), "\x00") {
		if name != "" {
			names = append(names, name)
		}
	}
	return names, nil
}

func getXattr(path, name string) ([]byte, error) {
	size, err := unix.Lgetxattr(path, name, nil)
	if err != nil {
		return nil, err
	}
	buf := make([]byte, size)
	n, err := unix.Lgetxattr(path, name, buf)
	if err != nil {
		return nil, err
	}
	return buf[:n], nil
}

func errnoName(err error) string {
	var e unix.Errno
	if errors.As(err, &e) {
		if n := unix.ErrnoName(e); n != "" {
			return n
		}
	}
	return err.Error()
}
