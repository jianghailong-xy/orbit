// Package sandboxtar is the tar side of `orbit sandbox cp` (docs/sandbox-design.md §7.2): Write makes the archive a
// copy in sends, and Extract unpacks the archive a copy out receives.
//
// A copy out reads a tar the sandbox wrote, and the sandbox is untrusted. Extract keeps only regular files,
// directories and links that stay inside the destination. It refuses absolute paths, "..", devices and links pointing
// out; on Windows also drive letters, "\", reserved names and names that differ only in case; on macOS, names that
// differ only in case. It counts bytes and entries as it reads the stream, and stops at the caps there, not after.
// Everything is extracted into a staging directory inside the destination first and moved into place only once the
// whole archive passed, so a refused copy leaves nothing behind.
package sandboxtar

import (
	"archive/tar"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
)

const (
	// MaxBytes is the most a copy moves, either way (SANDBOX_COPY_MAX_BYTES).
	MaxBytes int64 = 2 << 30
	// MaxEntries is the most entries a copy out extracts.
	MaxEntries = 1_000_000
	// maxName is the longest entry name or link target a copy out takes.
	maxName = 4096
	// linkHops is how many links a check follows in one name before it gives up on it.
	linkHops = 64
)

// Rules are the platform's extra refusals.
type Rules struct {
	Windows  bool // drive letters, "\", reserved names, characters Windows cannot hold
	CaseFold bool // names that differ only in case
}

// RulesFor is the rules for goos: Windows and macOS have case-insensitive file systems by default.
func RulesFor(goos string) Rules {
	return Rules{Windows: goos == "windows", CaseFold: goos == "windows" || goos == "darwin"}
}

type Limits struct {
	Bytes   int64 // the most bytes of the stream read
	Entries int   // the most entries extracted
}

var DefaultLimits = Limits{Bytes: MaxBytes, Entries: MaxEntries}

// Refused is an archive entry extraction refused.
type Refused struct {
	name string
	why  string
}

func (e *Refused) Error() string {
	return fmt.Sprintf("refused %q: %s; nothing was copied", e.name, e.why)
}

var (
	windowsDriveLetter = regexp.MustCompile(`^[A-Za-z]:`)
	windowsReserved    = regexp.MustCompile(`(?i)^(CON|PRN|AUX|NUL|COM[0-9¹²³]|LPT[0-9¹²³]|CONIN\$|CONOUT\$)$`)
)

// entryName checks one entry name and returns it cleaned, slash-separated and relative ("" for the
// archive's own root, "." or "./").
func entryName(name string, rules Rules) (string, error) {
	refuse := func(why string) (string, error) { return "", &Refused{name: name, why: why} }
	switch {
	case name == "":
		return refuse("an entry with no name")
	case len(name) > maxName:
		return refuse("a name longer than 4096 bytes")
	case strings.ContainsRune(name, 0):
		return refuse("a NUL byte in the name")
	case strings.HasPrefix(name, "/"):
		return refuse("an absolute path")
	}
	if rules.Windows {
		switch {
		case strings.Contains(name, `\`):
			return refuse(`a "\" in the name, which Windows reads as a separator`)
		case windowsDriveLetter.MatchString(name):
			return refuse("a drive letter")
		}
	}
	parts := strings.Split(strings.TrimSuffix(name, "/"), "/")
	kept := parts[:0]
	for _, part := range parts {
		switch part {
		case "..":
			return refuse(`a ".." in the path`)
		case "", ".":
			continue
		}
		if rules.Windows {
			if why := windowsNameProblem(part); why != "" {
				return refuse(why)
			}
		}
		kept = append(kept, part)
	}
	return strings.Join(kept, "/"), nil
}

// windowsNameProblem says why Windows cannot hold one path component, or "".
func windowsNameProblem(part string) string {
	for _, r := range part {
		if r < 0x20 || strings.ContainsRune(`<>:"|?*`, r) {
			if r == ':' {
				return `a ":" in the name (a drive letter or an alternate data stream on Windows)`
			}
			return fmt.Sprintf("the character %q, which Windows does not allow in a name", r)
		}
	}
	if strings.HasSuffix(part, ".") || strings.HasSuffix(part, " ") {
		return "a name ending in a dot or a space, which Windows drops"
	}
	stem := part
	if i := strings.IndexByte(stem, '.'); i >= 0 {
		stem = stem[:i]
	}
	if windowsReserved.MatchString(strings.TrimRight(stem, " ")) {
		return "a name Windows reserves for a device (" + strings.ToUpper(strings.TrimRight(stem, " ")) + ")"
	}
	return ""
}

// linkTarget checks a symbolic link's target, from the link at name: relative, and inside the destination
// by its words (sandboxLinksStayInside then follows the links it meets).
func linkTarget(name, target string, rules Rules) error {
	refuse := func(why string) error { return &Refused{name: name, why: why} }
	switch {
	case target == "":
		return refuse("a link to nothing")
	case len(target) > maxName:
		return refuse("a link target longer than 4096 bytes")
	case strings.ContainsRune(target, 0):
		return refuse("a NUL byte in the link target")
	case strings.HasPrefix(target, "/"):
		return refuse("a link to an absolute path, which points out of the destination")
	}
	if rules.Windows {
		switch {
		case strings.Contains(target, `\`):
			return refuse(`a link target with a "\", which Windows reads as a separator`)
		case windowsDriveLetter.MatchString(target):
			return refuse("a link to a drive letter, which points out of the destination")
		}
	}
	resolved := path.Join(path.Dir(name), target)
	if resolved == ".." || strings.HasPrefix(resolved, "../") {
		return refuse("a link pointing out of the destination")
	}
	return nil
}

// fold is a name as a case-insensitive file system compares it.
func fold(name string) string { return strings.ToLower(name) }

// Extract extracts the tar r into the directory dest (made if missing), under rules and limits. Nothing is
// left in dest unless the whole archive passed; an entry that would replace something in dest is refused too.
func Extract(r io.Reader, dest string, rules Rules, limits Limits) (err error) {
	if err := os.MkdirAll(dest, 0o755); err != nil {
		return err
	}
	staging, err := os.MkdirTemp(dest, ".orbit-sandbox-cp-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(staging)

	counted := &cappedReader{r: r, left: limits.Bytes}
	tr := tar.NewReader(counted)
	type entry struct {
		name string
		dir  bool
		reg  bool
	}
	seen := map[string]entry{}    // by name
	folded := map[string]string{} // folded name (and every folded parent) -> the name as written
	var links []string
	entries := 0
	for {
		hdr, err := tr.Next()
		if err == io.EOF {
			break
		}
		if err != nil {
			if counted.over {
				return fmt.Errorf("the copy passed %d bytes, the most one moves; nothing was copied", limits.Bytes)
			}
			return fmt.Errorf("reading the archive: %w; nothing was copied", err)
		}
		entries++
		if entries > limits.Entries {
			return fmt.Errorf("the copy has more than %d entries, the most one extracts; nothing was copied", limits.Entries)
		}
		name, err := entryName(hdr.Name, rules)
		if err != nil {
			return err
		}
		isDir := hdr.Typeflag == tar.TypeDir
		if name == "" {
			if isDir {
				continue // the archive's own root
			}
			return &Refused{name: hdr.Name, why: "an entry with no name"}
		}
		if rules.CaseFold {
			parts := strings.Split(name, "/")
			for i := range parts {
				prefix := strings.Join(parts[:i+1], "/")
				key := fold(prefix)
				if was, ok := folded[key]; ok && was != prefix {
					return &Refused{name: hdr.Name, why: fmt.Sprintf("%q and %q differ only in case, which this file system cannot tell apart", was, prefix)}
				}
				folded[key] = prefix
			}
		}
		if was, ok := seen[name]; ok && !(was.dir && isDir) {
			return &Refused{name: hdr.Name, why: "a name the archive holds twice"}
		}
		target := filepath.Join(staging, filepath.FromSlash(name))
		if err := makeParents(staging, name); err != nil {
			return &Refused{name: hdr.Name, why: err.Error()}
		}
		switch hdr.Typeflag {
		case tar.TypeDir:
			if err := os.Mkdir(target, fs.FileMode(hdr.Mode&0o777)|0o700); err != nil {
				// A directory an earlier entry's path made is this one.
				if fi, lerr := os.Lstat(target); lerr != nil || !fi.IsDir() {
					return &Refused{name: hdr.Name, why: "a name the archive holds twice"}
				}
			}
			seen[name] = entry{name: name, dir: true}
		case tar.TypeReg, tar.TypeRegA:
			if hdr.Size < 0 || hdr.Size > counted.left {
				return fmt.Errorf("the copy passed %d bytes, the most one moves; nothing was copied", limits.Bytes)
			}
			f, err := os.OpenFile(target, os.O_WRONLY|os.O_CREATE|os.O_EXCL, fs.FileMode(hdr.Mode&0o777)|0o600)
			if err != nil {
				return &Refused{name: hdr.Name, why: err.Error()}
			}
			_, err = io.Copy(f, tr)
			if cerr := f.Close(); err == nil {
				err = cerr
			}
			if err != nil {
				if counted.over {
					return fmt.Errorf("the copy passed %d bytes, the most one moves; nothing was copied", limits.Bytes)
				}
				return fmt.Errorf("writing %q: %w; nothing was copied", hdr.Name, err)
			}
			_ = os.Chtimes(target, hdr.ModTime, hdr.ModTime)
			seen[name] = entry{name: name, reg: true}
		case tar.TypeSymlink:
			if err := linkTarget(name, hdr.Linkname, rules); err != nil {
				return err
			}
			if err := os.Symlink(filepath.FromSlash(hdr.Linkname), target); err != nil {
				if runtime.GOOS == "windows" {
					return fmt.Errorf("the link %q could not be made (%v): Windows makes links only with Developer Mode on or as an administrator; nothing was copied", hdr.Name, err)
				}
				return &Refused{name: hdr.Name, why: err.Error()}
			}
			links = append(links, name)
			seen[name] = entry{name: name}
		case tar.TypeLink:
			other, err := entryName(hdr.Linkname, rules)
			if err != nil || !seen[other].reg {
				return &Refused{name: hdr.Name, why: "a hard link to something that is not a file this copy already made"}
			}
			from := filepath.Join(staging, filepath.FromSlash(other))
			if err := os.Link(from, target); err != nil {
				if err := copyFile(from, target); err != nil {
					return &Refused{name: hdr.Name, why: err.Error()}
				}
			}
			seen[name] = entry{name: name, reg: true}
		case tar.TypeChar, tar.TypeBlock:
			return &Refused{name: hdr.Name, why: "a device"}
		case tar.TypeFifo:
			return &Refused{name: hdr.Name, why: "a named pipe"}
		default:
			return &Refused{name: hdr.Name, why: fmt.Sprintf("an entry of type %q, which a copy does not make", string(hdr.Typeflag))}
		}
	}
	// The stream's own end says whether the sandbox finished the copy: until then nothing is moved into place.
	if _, err := io.Copy(io.Discard, counted); err != nil {
		if counted.over {
			return fmt.Errorf("the copy passed %d bytes, the most one moves; nothing was copied", limits.Bytes)
		}
		return fmt.Errorf("%w; nothing was copied", err)
	}
	// A link's target can name another link made after it; only now are they all there to follow.
	for _, name := range links {
		if err := linkStaysInside(staging, name); err != nil {
			return err
		}
	}
	return moveIntoPlace(staging, dest)
}

// cappedReader reads at most left bytes and marks a stream that had more.
type cappedReader struct {
	r    io.Reader
	left int64
	over bool
}

func (c *cappedReader) Read(p []byte) (int, error) {
	if c.left <= 0 {
		// One byte more says whether the stream is longer than the cap.
		var one [1]byte
		if n, _ := c.r.Read(one[:]); n > 0 {
			c.over = true
			return 0, errors.New("the copy is over its cap")
		}
		return 0, io.EOF
	}
	if int64(len(p)) > c.left {
		p = p[:c.left]
	}
	n, err := c.r.Read(p)
	c.left -= int64(n)
	return n, err
}

// makeParents makes name's parent directories inside root, none of which may be a link: nothing is written
// through a link, whatever it points at.
func makeParents(root, name string) error {
	parts := strings.Split(name, "/")
	at := root
	for _, part := range parts[:len(parts)-1] {
		at = filepath.Join(at, part)
		fi, err := os.Lstat(at)
		switch {
		case errors.Is(err, fs.ErrNotExist):
			if err := os.Mkdir(at, 0o755); err != nil {
				return err
			}
		case err != nil:
			return err
		case fi.Mode()&fs.ModeSymlink != 0:
			return errors.New("a path that goes through a link")
		case !fi.IsDir():
			return errors.New("a path that goes through a file")
		}
	}
	return nil
}

// linkStaysInside follows the link at name, and every link its target meets, and refuses it if any step
// leaves root. A name not there (yet) is taken by its words.
func linkStaysInside(root, name string) error {
	refuse := &Refused{name: name, why: "a link pointing out of the destination"}
	stack := strings.Split(path.Dir(name), "/")
	if path.Dir(name) == "." {
		stack = nil
	}
	target, err := os.Readlink(filepath.Join(root, filepath.FromSlash(name)))
	if err != nil {
		return err
	}
	queue := strings.Split(filepath.ToSlash(target), "/")
	hops := 0
	for len(queue) > 0 {
		part := queue[0]
		queue = queue[1:]
		switch part {
		case "", ".":
			continue
		case "..":
			if len(stack) == 0 {
				return refuse
			}
			stack = stack[:len(stack)-1]
			continue
		}
		at := filepath.Join(append([]string{root}, append(stack, part)...)...)
		fi, err := os.Lstat(at)
		if err != nil || fi.Mode()&fs.ModeSymlink == 0 {
			stack = append(stack, part)
			continue
		}
		if hops++; hops > linkHops {
			return &Refused{name: name, why: "a loop of links"}
		}
		next, err := os.Readlink(at)
		if err != nil {
			return err
		}
		next = filepath.ToSlash(next)
		if strings.HasPrefix(next, "/") || windowsDriveLetter.MatchString(next) {
			return refuse
		}
		queue = append(strings.Split(next, "/"), queue...)
	}
	return nil
}

// moveIntoPlace moves staging's entries into dest, refusing first if any of them is already there.
func moveIntoPlace(staging, dest string) error {
	entries, err := os.ReadDir(staging)
	if err != nil {
		return err
	}
	for _, e := range entries {
		if _, err := os.Lstat(filepath.Join(dest, e.Name())); err == nil {
			return fmt.Errorf("%s is already there: copy into another directory, or move it away first; nothing was copied", filepath.Join(dest, e.Name()))
		}
	}
	for _, e := range entries {
		if err := os.Rename(filepath.Join(staging, e.Name()), filepath.Join(dest, e.Name())); err != nil {
			return err
		}
	}
	return nil
}

func copyFile(from, to string) error {
	in, err := os.Open(from)
	if err != nil {
		return err
	}
	defer in.Close()
	fi, err := in.Stat()
	if err != nil {
		return err
	}
	out, err := os.OpenFile(to, os.O_WRONLY|os.O_CREATE|os.O_EXCL, fi.Mode().Perm())
	if err != nil {
		return err
	}
	if _, err := io.Copy(out, in); err != nil {
		out.Close()
		return err
	}
	return out.Close()
}

// Write writes src as `tar -C dirname(src) -c basename(src)` would, at most limit bytes of file content.
// Hard links go as copies; sockets and devices are skipped with a line on warn.
func Write(w io.Writer, src string, limit int64, warn io.Writer) error {
	src = filepath.Clean(src)
	base := filepath.Base(src)
	tw := tar.NewWriter(w)
	var total int64
	err := filepath.WalkDir(src, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		fi, err := os.Lstat(p)
		if err != nil {
			return err
		}
		rel, err := filepath.Rel(src, p)
		if err != nil {
			return err
		}
		name := path.Join(base, filepath.ToSlash(rel))
		var link string
		switch {
		case fi.Mode()&fs.ModeSymlink != 0:
			if link, err = os.Readlink(p); err != nil {
				return err
			}
			link = filepath.ToSlash(link)
		case fi.IsDir(), fi.Mode().IsRegular():
		default:
			fmt.Fprintf(warn, "orbit sandbox cp: %s: skipped: not a file, directory or link\n", p)
			return nil
		}
		hdr, err := tar.FileInfoHeader(fi, link)
		if err != nil {
			return err
		}
		hdr.Name, hdr.Uname, hdr.Gname, hdr.Uid, hdr.Gid = name, "", "", 0, 0
		if fi.IsDir() {
			hdr.Name += "/"
		}
		if fi.Mode().IsRegular() {
			if total += fi.Size(); total > limit {
				return fmt.Errorf("the copy is over %d bytes, the most one moves", limit)
			}
		}
		if err := tw.WriteHeader(hdr); err != nil {
			return err
		}
		if !fi.Mode().IsRegular() {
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
