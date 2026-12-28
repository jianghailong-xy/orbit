package main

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

// ctl tar-in PATH and ctl tar-out PATH (§8): the copies of `orbit sandbox cp` and the seed. Both run in the command
// helper, inside the sandbox's root with CAP_SYS_ADMIN dropped, as root of the sandbox, so every path, and every
// link met on the way, is resolved inside the sandbox. The caller's stdin or stdout is the archive, passed straight
// to the helper: an archive is never kept in the output file.
//
// tar-out PATH writes PATH as `tar -C dirname(PATH) -c basename(PATH)` would: its entries are named from PATH's last
// component, links are kept as links, hard links as hard links, with numeric owners, modes and times. tar-in PATH
// extracts into the directory PATH (made if missing); an entry whose name is absolute or leaves PATH is refused.

func tarOut(w io.Writer, src string) error {
	return tarOutTree(w, src, nil)
}

func tarOutTree(w io.Writer, src string, excluded map[string]bool) error {
	src = filepath.Clean(src)
	base := filepath.Base(src)
	if src == "/" {
		base = "."
	}
	tw := tar.NewWriter(w)
	links := map[[2]uint64]string{}
	err := filepath.WalkDir(src, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if excluded[p] {
			if d.IsDir() {
				return filepath.SkipDir
			}
			return nil
		}
		fi, err := os.Lstat(p)
		if err != nil {
			return err
		}
		if excluded != nil && fi.Mode()&(fs.ModeDevice|fs.ModeNamedPipe|fs.ModeSocket) != 0 {
			return nil
		}
		rel, _ := filepath.Rel(src, p)
		name := path.Join(base, filepath.ToSlash(rel))
		var target string
		if fi.Mode()&fs.ModeSymlink != 0 {
			if target, err = os.Readlink(p); err != nil {
				return err
			}
		}
		hdr, err := tar.FileInfoHeader(fi, target)
		if err != nil {
			fmt.Fprintf(os.Stderr, "orbit-sandbox-init: %s: skipped: %v\n", p, err) // a socket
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

func tarIn(r io.Reader, dst string) error {
	return tarInTree(r, dst, false)
}

func tarInTree(r io.Reader, dst string, serviceCopy bool) error {
	dst = filepath.Clean(dst)
	if err := os.MkdirAll(dst, 0o755); err != nil {
		return err
	}
	type dirMeta struct {
		path string
		hdr  *tar.Header
	}
	var dirs []dirMeta
	root := os.Geteuid() == 0
	tr := tar.NewReader(r)
	for {
		hdr, err := tr.Next()
		if err == io.EOF {
			break
		}
		if err != nil {
			return err
		}
		name := path.Clean(hdr.Name)
		if path.IsAbs(hdr.Name) || name == ".." || strings.HasPrefix(name, "../") {
			return fmt.Errorf("%q: an entry outside %s is refused", hdr.Name, dst)
		}
		target := filepath.Join(dst, filepath.FromSlash(name))
		if err := os.MkdirAll(filepath.Dir(target), 0o755); err != nil {
			return err
		}
		mode := uint32(hdr.Mode) & 0o7777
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
			continue // owner, mode and times once its content is in
		case tar.TypeReg:
			if err := removeNonDir(target); err != nil {
				return err
			}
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
			if err := removeNonDir(target); err != nil {
				return err
			}
			if err := os.Symlink(hdr.Linkname, target); err != nil {
				return err
			}
		case tar.TypeLink:
			old := path.Clean(hdr.Linkname)
			if path.IsAbs(hdr.Linkname) || old == ".." || strings.HasPrefix(old, "../") {
				return fmt.Errorf("%q: a hard link to %q outside %s is refused", hdr.Name, hdr.Linkname, dst)
			}
			if err := removeNonDir(target); err != nil {
				return err
			}
			if err := os.Link(filepath.Join(dst, filepath.FromSlash(old)), target); err != nil {
				return err
			}
			continue // shares the first name's metadata
		case tar.TypeFifo, tar.TypeChar, tar.TypeBlock:
			if serviceCopy {
				return errors.New("device and FIFO entries are refused during promotion")
			}
			if err := removeNonDir(target); err != nil {
				return err
			}
			kind := map[byte]uint32{tar.TypeFifo: unix.S_IFIFO, tar.TypeChar: unix.S_IFCHR, tar.TypeBlock: unix.S_IFBLK}[hdr.Typeflag]
			if err := unix.Mknod(target, kind|mode, int(unix.Mkdev(uint32(hdr.Devmajor), uint32(hdr.Devminor)))); err != nil {
				return fmt.Errorf("%s: %w", target, err)
			}
		default:
			fmt.Fprintf(os.Stderr, "orbit-sandbox-init: %s: skipped: an entry of type %q\n", hdr.Name, hdr.Typeflag)
			continue
		}
		if err := setTarMeta(target, hdr, root); err != nil {
			return err
		}
	}
	// Deepest first, so a directory's time is set after its content is written and a read-only one was writable.
	sort.Slice(dirs, func(i, j int) bool { return len(dirs[i].path) > len(dirs[j].path) })
	for _, d := range dirs {
		if err := setTarMeta(d.path, d.hdr, root); err != nil {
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

// setTarMeta gives p the entry's owner (when extracting as root), mode and modification time, without following a
// link.
func setTarMeta(p string, hdr *tar.Header, root bool) error {
	if root {
		if err := os.Lchown(p, hdr.Uid, hdr.Gid); err != nil {
			return err
		}
	}
	mtime := unix.NsecToTimespec(hdr.ModTime.UnixNano())
	if hdr.Typeflag == tar.TypeSymlink {
		return unix.UtimesNanoAt(unix.AT_FDCWD, p, []unix.Timespec{mtime, mtime}, unix.AT_SYMLINK_NOFOLLOW)
	}
	if err := os.Chmod(p, fs.FileMode(hdr.Mode&0o777)|unixModeBits(hdr.Mode)); err != nil {
		return err
	}
	return os.Chtimes(p, time.Unix(0, hdr.ModTime.UnixNano()), hdr.ModTime)
}

func unixModeBits(m int64) fs.FileMode {
	var out fs.FileMode
	if m&0o4000 != 0 {
		out |= fs.ModeSetuid
	}
	if m&0o2000 != 0 {
		out |= fs.ModeSetgid
	}
	if m&0o1000 != 0 {
		out |= fs.ModeSticky
	}
	return out
}
