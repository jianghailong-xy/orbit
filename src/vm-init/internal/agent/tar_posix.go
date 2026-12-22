//go:build !windows

package agent

import (
	"archive/tar"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"sort"
	"strings"
	"syscall"
	"time"

	"golang.org/x/sys/unix"
)

// A macOS guest's copies follow the Linux sandbox's rules (src/sandbox-init/tar.go): links are kept as links and hard
// links as hard links, an entry whose name is absolute or leaves the directory is refused, and a link met on the way is
// followed, because the guest is the boundary. The agent is an ordinary user, so it sets no owners.

func writePosixTar(w io.Writer, d diag, src string) error {
	base := filepath.Base(src)
	if src == "/" {
		base = "."
	}
	tw := tar.NewWriter(w)
	links := map[[2]uint64]string{}
	err := filepath.WalkDir(src, func(p string, _ fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		fi, err := os.Lstat(p)
		if err != nil {
			return err
		}
		rel, _ := filepath.Rel(src, p)
		name := path.Join(base, rel)
		var target string
		if fi.Mode()&fs.ModeSymlink != 0 {
			if target, err = os.Readlink(p); err != nil {
				return err
			}
		}
		hdr, err := tar.FileInfoHeader(fi, target)
		if err != nil {
			d.printf("%s: skipped: %v", p, err) // a socket
			return nil
		}
		hdr.Name, hdr.Uname, hdr.Gname = name, "", ""
		if fi.IsDir() {
			hdr.Name += "/"
		}
		if st, ok := fi.Sys().(*syscall.Stat_t); ok && fi.Mode().IsRegular() && st.Nlink > 1 {
			key := [2]uint64{uint64(st.Dev), st.Ino}
			if first, ok := links[key]; ok {
				hdr.Typeflag, hdr.Linkname, hdr.Size = tar.TypeLink, first, 0
			} else {
				links[key] = name
			}
		}
		if err := tw.WriteHeader(hdr); err != nil {
			return err
		}
		if hdr.Typeflag != tar.TypeReg {
			return nil
		}
		f, err := os.Open(p)
		if err != nil {
			return err
		}
		defer f.Close()
		if _, err := io.CopyN(tw, f, hdr.Size); err != nil {
			return fmt.Errorf("%s: %w (did it change while it was copied?)", p, err)
		}
		return nil
	})
	if err != nil {
		return err
	}
	return tw.Close()
}

func extractPosixTar(r io.Reader, d diag, dst string) error {
	if err := os.MkdirAll(dst, 0o755); err != nil {
		return err
	}
	type dirMeta struct {
		path string
		hdr  *tar.Header
	}
	var dirs []dirMeta
	outside := func(name string) bool {
		c := path.Clean(name)
		return path.IsAbs(name) || c == ".." || strings.HasPrefix(c, "../")
	}
	tr := tar.NewReader(r)
	for {
		hdr, err := tr.Next()
		if err == io.EOF {
			break
		}
		if err != nil {
			return err
		}
		if outside(hdr.Name) {
			return fmt.Errorf("%q: an entry outside %s is refused", hdr.Name, dst)
		}
		switch hdr.Typeflag {
		case tar.TypeDir, tar.TypeReg, tar.TypeSymlink, tar.TypeLink, tar.TypeFifo:
		default:
			d.printf("%s: skipped: an entry of type %q", hdr.Name, hdr.Typeflag)
			continue
		}
		target := filepath.Join(dst, hdr.Name)
		if err := os.MkdirAll(filepath.Dir(target), 0o755); err != nil {
			return err
		}
		if hdr.Typeflag != tar.TypeDir {
			if err := removeNonDir(target); err != nil {
				return err
			}
		}
		switch hdr.Typeflag {
		case tar.TypeDir:
			if fi, err := os.Lstat(target); err != nil || !fi.IsDir() {
				if err == nil {
					if err := os.Remove(target); err != nil {
						return err
					}
				}
				if err := os.Mkdir(target, 0o700); err != nil {
					return err
				}
			}
			dirs = append(dirs, dirMeta{target, hdr})
			continue // mode and times once its content is in
		case tar.TypeReg:
			f, err := os.OpenFile(target, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
			if err != nil {
				return err
			}
			_, err = io.Copy(f, tr)
			if cerr := f.Close(); err == nil {
				err = cerr
			}
			if err != nil {
				return fmt.Errorf("%s: %w", target, err)
			}
		case tar.TypeSymlink:
			if err := os.Symlink(hdr.Linkname, target); err != nil {
				return err
			}
		case tar.TypeLink:
			if outside(hdr.Linkname) {
				return fmt.Errorf("%q: a hard link to %q outside %s is refused", hdr.Name, hdr.Linkname, dst)
			}
			if err := os.Link(filepath.Join(dst, hdr.Linkname), target); err != nil {
				return err
			}
			continue // shares the first name's metadata
		case tar.TypeFifo:
			if err := unix.Mkfifo(target, 0o600); err != nil {
				return fmt.Errorf("%s: %w", target, err)
			}
		}
		if err := setPosixMeta(target, hdr); err != nil {
			return err
		}
	}
	// Deepest first, so a directory's time is set after its content is written and a read-only one was writable.
	sort.Slice(dirs, func(i, j int) bool { return len(dirs[i].path) > len(dirs[j].path) })
	for _, dm := range dirs {
		if err := setPosixMeta(dm.path, dm.hdr); err != nil {
			return err
		}
	}
	return nil
}

func removeNonDir(p string) error {
	fi, err := os.Lstat(p)
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	if fi.IsDir() {
		return fmt.Errorf("%s: a directory is there", p)
	}
	return os.Remove(p)
}

// setPosixMeta gives p the entry's mode and modification time, without following a link.
func setPosixMeta(p string, hdr *tar.Header) error {
	if hdr.Typeflag == tar.TypeSymlink {
		mtime := unix.NsecToTimespec(hdr.ModTime.UnixNano())
		return unix.UtimesNanoAt(unix.AT_FDCWD, p, []unix.Timespec{mtime, mtime}, unix.AT_SYMLINK_NOFOLLOW)
	}
	if err := os.Chmod(p, hdr.FileInfo().Mode()&(fs.ModePerm|fs.ModeSetuid|fs.ModeSetgid|fs.ModeSticky)); err != nil {
		return err
	}
	return os.Chtimes(p, time.Time{}, hdr.ModTime)
}
