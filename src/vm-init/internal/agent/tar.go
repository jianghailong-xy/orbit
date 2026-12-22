package agent

import (
	"archive/tar"
	"context"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"orbit/vm-init/internal/mux"
	"orbit/vm-init/internal/winpath"
	"orbit/vm-init/internal/wire"
)

// tar-in PATH and tar-out PATH (§7): Go's archive/tar with the Windows path rule. tar-out writes PATH as
// `tar -C dirname(PATH) -c basename(PATH)` would: its entries are named from PATH's last component, and a reparse
// point (a junction or a symbolic link) is skipped with a note, never followed. tar-in extracts into the directory
// PATH (made if missing) and refuses an entry that leaves PATH, names a device or a stream, or would be written
// through a reparse point. A macOS guest's copies are in tar_posix.go.

// diag writes the copy's notes to the call as stderr.
type diag struct {
	s    *mux.Stream
	ctx  context.Context
	name string // Agent.Name
}

func (d diag) printf(format string, a ...any) {
	_ = d.s.Write(d.ctx, wire.KindStderr, []byte(d.name+": "+fmt.Sprintf(format, a...)+"\n"))
}

// streamWriter is the archive going out as stdout data.
type streamWriter struct {
	s   *mux.Stream
	ctx context.Context
}

func (w streamWriter) Write(p []byte) (int, error) {
	if err := w.s.Write(w.ctx, wire.KindStdout, p); err != nil {
		return 0, err
	}
	return len(p), nil
}

func (a *Agent) tarOut(s *mux.Stream, src string) {
	ctx := context.Background()
	d := diag{s, ctx, a.Name}
	write := writeTar
	if a.Posix {
		write = writePosixTar
	}
	err := write(streamWriter{s, ctx}, d, src)
	end(s, d, err)
}

// end sends the copy's exit: 0, or 1 with the reason as a note.
func end(s *mux.Stream, d diag, err error) {
	code := 0
	if err != nil {
		if errors.Is(err, mux.ErrClosed) {
			_ = s.Send(wire.Control{Closed: true})
			return
		}
		d.printf("%v", err)
		code = 1
	}
	_ = s.Send(wire.Control{Exit: &wire.Ended{Code: &code, At: time.Now().UTC().Format(time.RFC3339Nano)}})
}

func writeTar(w io.Writer, d diag, src string) error {
	src = filepath.Clean(src)
	fi, err := os.Lstat(src)
	if err != nil {
		return err
	}
	if isReparsePoint(fi) {
		return fmt.Errorf("%s is a reparse point, which a copy does not follow", src)
	}
	base := filepath.Base(src)
	if base == string(filepath.Separator) || base == "." || strings.HasSuffix(src, `:\`) {
		base = "."
	}
	tw := tar.NewWriter(w)
	err = filepath.WalkDir(src, func(p string, de fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		fi, err := os.Lstat(p)
		if err != nil {
			return err
		}
		if isReparsePoint(fi) {
			d.printf("%s: skipped: a reparse point", p)
			if de.IsDir() {
				return fs.SkipDir // WalkDir would descend by de; for a file, SkipDir would skip its siblings
			}
			return nil
		}
		if !fi.IsDir() && !fi.Mode().IsRegular() {
			d.printf("%s: skipped: not a file or a directory", p)
			return nil
		}
		rel, _ := filepath.Rel(src, p)
		hdr, err := tar.FileInfoHeader(fi, "")
		if err != nil {
			d.printf("%s: skipped: %v", p, err)
			return nil
		}
		hdr.Name = path.Join(base, filepath.ToSlash(rel))
		hdr.Uname, hdr.Gname, hdr.Uid, hdr.Gid = "", "", 0, 0
		if fi.IsDir() {
			hdr.Name += "/"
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

// streamReader is the archive coming in as stdin data, ended by an empty record.
type streamReader struct {
	s   *mux.Stream
	ctx context.Context
	buf []byte
	eof bool
}

func (r *streamReader) Read(p []byte) (int, error) {
	for len(r.buf) == 0 {
		if r.eof {
			return 0, io.EOF
		}
		ev, err := r.s.Recv(r.ctx)
		if err != nil {
			return 0, err
		}
		if ev.Kind != wire.KindStdin {
			continue
		}
		if len(ev.Data) == 0 {
			r.eof = true
			continue
		}
		r.buf = ev.Data
	}
	n := copy(p, r.buf)
	r.buf = r.buf[n:]
	return n, nil
}

func (a *Agent) tarIn(s *mux.Stream, dst string) {
	ctx := context.Background()
	d := diag{s, ctx, a.Name}
	in := &streamReader{s: s, ctx: ctx}
	extract := extractTar
	if a.Posix {
		extract = extractPosixTar
	}
	err := extract(in, d, dst)
	if err == nil {
		// The client ends its stream after the archive's own end; take what is left of it before the exit.
		_, err = io.Copy(io.Discard, in)
	}
	end(s, d, err)
}

func extractTar(r io.Reader, d diag, dst string) error {
	dst = filepath.Clean(dst)
	if err := noReparseOnTheWay(dst); err != nil {
		return err
	}
	if err := os.MkdirAll(dst, 0o755); err != nil {
		return err
	}
	checked := map[string]bool{}
	type dirTime struct {
		path string
		mod  time.Time
	}
	var dirs []dirTime
	tr := tar.NewReader(r)
	for {
		hdr, err := tr.Next()
		if err == io.EOF {
			break
		}
		if err != nil {
			return err
		}
		name := strings.TrimSuffix(hdr.Name, "/")
		if name == "" || name == "." {
			continue
		}
		if winpath.CheckName(name) != nil {
			return fmt.Errorf("%q: an entry outside %s, or naming a device or a stream, is refused", hdr.Name, dst)
		}
		target := filepath.Join(dst, filepath.FromSlash(path.Clean(strings.ReplaceAll(name, `\`, "/"))))
		if target == dst || !strings.HasPrefix(target, dst+string(filepath.Separator)) {
			return fmt.Errorf("%q: an entry outside %s is refused", hdr.Name, dst)
		}
		if err := parentsSafe(dst, filepath.Dir(target), checked); err != nil {
			return fmt.Errorf("%q: %w", hdr.Name, err)
		}
		switch hdr.Typeflag {
		case tar.TypeDir:
			if fi, err := os.Lstat(target); err == nil {
				if isReparsePoint(fi) || !fi.IsDir() {
					return fmt.Errorf("%q: something other than a directory is there", hdr.Name)
				}
			} else if err := os.Mkdir(target, 0o755); err != nil {
				return err
			}
			checked[target] = true
			dirs = append(dirs, dirTime{target, hdr.ModTime})
		case tar.TypeReg:
			if err := removeFile(target); err != nil {
				return fmt.Errorf("%q: %w", hdr.Name, err)
			}
			f, err := os.OpenFile(target, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o644)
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
			if err := setFileMeta(target, hdr); err != nil {
				return err
			}
		case tar.TypeLink:
			old := strings.TrimSuffix(hdr.Linkname, "/")
			if winpath.CheckName(old) != nil {
				return fmt.Errorf("%q: a hard link to %q outside %s is refused", hdr.Name, hdr.Linkname, dst)
			}
			src := filepath.Join(dst, filepath.FromSlash(path.Clean(strings.ReplaceAll(old, `\`, "/"))))
			if err := parentsSafe(dst, filepath.Dir(src), checked); err != nil {
				return fmt.Errorf("%q: %w", hdr.Name, err)
			}
			if err := removeFile(target); err != nil {
				return fmt.Errorf("%q: %w", hdr.Name, err)
			}
			if err := os.Link(src, target); err != nil {
				return err
			}
		case tar.TypeSymlink:
			d.printf("%s: skipped: a symbolic link (a copy into Windows creates no reparse points)", hdr.Name)
		default:
			d.printf("%s: skipped: an entry of type %q", hdr.Name, hdr.Typeflag)
		}
	}
	// Deepest first, so a directory's time is set after its content is written.
	sort.Slice(dirs, func(i, j int) bool { return len(dirs[i].path) > len(dirs[j].path) })
	for _, dt := range dirs {
		_ = os.Chtimes(dt.path, dt.mod, dt.mod)
	}
	return nil
}

// noReparseOnTheWay refuses a destination when it, or any directory above it, is a reparse point.
func noReparseOnTheWay(dst string) error {
	for p := dst; ; {
		fi, err := os.Lstat(p)
		if err == nil && isReparsePoint(fi) {
			return fmt.Errorf("%s is a reparse point, which a copy does not write through", p)
		}
		parent := filepath.Dir(p)
		if parent == p {
			return nil
		}
		p = parent
	}
}

// parentsSafe makes the directories from dst down to dir, refusing any that exists as a reparse point or a file.
func parentsSafe(dst, dir string, checked map[string]bool) error {
	if dir == dst || checked[dir] {
		return nil
	}
	if err := parentsSafe(dst, filepath.Dir(dir), checked); err != nil {
		return err
	}
	fi, err := os.Lstat(dir)
	switch {
	case err == nil && isReparsePoint(fi):
		return fmt.Errorf("%s is a reparse point, which a copy does not write through", dir)
	case err == nil && !fi.IsDir():
		return fmt.Errorf("%s is not a directory", dir)
	case errors.Is(err, fs.ErrNotExist):
		if err := os.Mkdir(dir, 0o755); err != nil {
			return err
		}
	case err != nil:
		return err
	}
	checked[dir] = true
	return nil
}

func removeFile(p string) error {
	fi, err := os.Lstat(p)
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	if fi.IsDir() || isReparsePoint(fi) {
		return fmt.Errorf("%s: a directory or a reparse point is there", p)
	}
	if fi.Mode().Perm()&0o200 == 0 {
		_ = os.Chmod(p, 0o644)
	}
	return os.Remove(p)
}

// setFileMeta gives an extracted file its modification time and permission bits. On Windows only the owner's write
// bit counts: without it the file is read-only.
func setFileMeta(p string, hdr *tar.Header) error {
	if err := os.Chtimes(p, hdr.ModTime, hdr.ModTime); err != nil {
		return err
	}
	return os.Chmod(p, fs.FileMode(hdr.Mode)&fs.ModePerm)
}
