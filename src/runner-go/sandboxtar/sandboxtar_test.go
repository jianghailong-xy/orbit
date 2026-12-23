package sandboxtar

import (
	"archive/tar"
	"bytes"
	"errors"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

// docs/sandbox-design.md §7.2 and §12.10: a copy out refuses a hostile tar (.., an absolute path, a link pointing out,
// a device) on Linux, macOS and Windows; on Windows also drive letters, "\", reserved names and names that differ only
// in case; on macOS names that differ only in case. These tests run on every OS the runner is built for: each case
// under each OS's rules (the checks are made before anything is written, so any host can hold them), and again under
// this host's own rules, against its own file system.

type ent struct {
	name     string
	typ      byte
	body     string
	link     string
	mode     int64
	devMajor int64
}

func reg(name, body string) ent { return ent{name: name, typ: tar.TypeReg, body: body, mode: 0o644} }
func dir(name string) ent       { return ent{name: name, typ: tar.TypeDir, mode: 0o755} }
func symlink(name, target string) ent {
	return ent{name: name, typ: tar.TypeSymlink, link: target, mode: 0o777}
}
func hardlink(name, target string) ent {
	return ent{name: name, typ: tar.TypeLink, link: target, mode: 0o644}
}

func tarOf(t *testing.T, entries ...ent) []byte {
	t.Helper()
	var buf bytes.Buffer
	tw := tar.NewWriter(&buf)
	for _, e := range entries {
		hdr := &tar.Header{Name: e.name, Typeflag: e.typ, Mode: e.mode, Linkname: e.link, ModTime: time.Unix(1_700_000_000, 0), Format: tar.FormatPAX}
		if e.typ == tar.TypeReg {
			hdr.Size = int64(len(e.body))
		}
		if e.typ == tar.TypeChar || e.typ == tar.TypeBlock {
			hdr.Devmajor, hdr.Devminor = e.devMajor, 3
		}
		if err := tw.WriteHeader(hdr); err != nil {
			t.Fatalf("header %q: %v", e.name, err)
		}
		if e.typ == tar.TypeReg {
			if _, err := io.WriteString(tw, e.body); err != nil {
				t.Fatal(err)
			}
		}
	}
	if err := tw.Close(); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

// hostile is one archive a copy out must refuse. on says which rules refuse it: "" every OS's, "windows" Windows',
// "casefold" those of macOS and Windows. symlinks marks a case that only reaches its check once links are made.
type hostile struct {
	name     string
	on       string
	symlinks bool
	entries  []ent
}

var hostileTars = []hostile{
	// ".."
	{name: "dot-dot", entries: []ent{reg("../evil.txt", "x")}},
	{name: "dot-dot nested", entries: []ent{dir("a/"), reg("a/../../evil.txt", "x")}},
	{name: "dot-dot inside", entries: []ent{dir("a/"), reg("a/../b.txt", "x")}},
	{name: "dot-dot directory", entries: []ent{dir("../up/")}},
	// absolute paths
	{name: "absolute path", entries: []ent{reg("/tmp/orbit-sandbox-evil.txt", "x")}},
	{name: "absolute directory", entries: []ent{dir("/etc/")}},
	// links pointing out
	{name: "link out by dot-dot", entries: []ent{symlink("l", "../outside")}},
	{name: "link to an absolute path", entries: []ent{symlink("l", "/etc/passwd")}},
	{name: "link out from deep", entries: []ent{dir("a/"), dir("a/b/"), symlink("a/b/l", "../../../x")}},
	{name: "link out then a file through it", entries: []ent{symlink("d", "../outside"), reg("d/evil.txt", "x")}},
	{name: "file written through a link", symlinks: true, entries: []ent{dir("sub/"), symlink("d", "sub"), reg("d/x.txt", "x")}},
	{name: "link out through another link", symlinks: true, entries: []ent{symlink("s", "."), symlink("l", "s/..")}},
	{name: "link out through a link made after it", symlinks: true, entries: []ent{symlink("l", "s/.."), symlink("s", ".")}},
	{name: "hard link out", entries: []ent{hardlink("h", "../outside/secret")}},
	{name: "hard link to an absolute path", entries: []ent{hardlink("h", "/etc/passwd")}},
	{name: "hard link to nothing in the archive", entries: []ent{hardlink("h", "missing.txt")}},
	// devices
	{name: "character device", entries: []ent{{name: "null", typ: tar.TypeChar, mode: 0o666, devMajor: 1}}},
	{name: "block device", entries: []ent{{name: "sda", typ: tar.TypeBlock, mode: 0o660, devMajor: 8}}},
	{name: "named pipe", entries: []ent{{name: "fifo", typ: tar.TypeFifo, mode: 0o644}}},
	// Windows: drive letters, "\", reserved names, case
	{name: "drive letter", on: "windows", entries: []ent{reg("C:/Windows/evil.txt", "x")}},
	{name: "drive-relative path", on: "windows", entries: []ent{reg("C:evil.txt", "x")}},
	{name: "backslash dot-dot", on: "windows", entries: []ent{reg(`a\..\..\evil.txt`, "x")}},
	{name: "backslash root", on: "windows", entries: []ent{reg(`\Windows\evil.txt`, "x")}},
	{name: "reserved name CON", on: "windows", entries: []ent{reg("CON", "x")}},
	{name: "reserved name with an extension", on: "windows", entries: []ent{reg("nul.txt", "x")}},
	{name: "reserved name in a directory", on: "windows", entries: []ent{dir("dir/"), reg("dir/AUX", "x")}},
	{name: "reserved serial port", on: "windows", entries: []ent{reg("com1.log", "x")}},
	{name: "reserved printer port", on: "windows", entries: []ent{dir("LPT9/")}},
	{name: "alternate data stream", on: "windows", entries: []ent{reg("file.txt:hidden", "x")}},
	{name: "trailing dot", on: "windows", entries: []ent{reg("evil.", "x")}},
	{name: "link with a backslash", on: "windows", entries: []ent{symlink("l", `..\..\x`)}},
	{name: "link to a drive letter", on: "windows", entries: []ent{symlink("l", "C:/Windows")}},
	{name: "Windows case collision", on: "windows", entries: []ent{reg("Readme.md", "a"), reg("README.md", "b")}},
	// macOS (and Windows): names that differ only in case
	{name: "case collision of files", on: "casefold", entries: []ent{dir("a/"), reg("a/File", "a"), reg("a/file", "b")}},
	{name: "case collision of directories", on: "casefold", entries: []ent{reg("Dir/x", "a"), reg("dir/y", "b")}},
	{name: "case collision of a link and a file", on: "casefold", symlinks: true, entries: []ent{reg("x", "a"), symlink("Link", "x"), reg("link", "b")}},
}

func (h hostile) refusedBy(rules Rules) bool {
	switch h.on {
	case "windows":
		return rules.Windows
	case "casefold":
		return rules.CaseFold
	}
	return true
}

var osRules = map[string]Rules{"linux": RulesFor("linux"), "darwin": RulesFor("darwin"), "windows": RulesFor("windows")}

// canSymlink is whether this host makes links (Windows needs Developer Mode or an administrator).
func canSymlink(t *testing.T) bool {
	t.Helper()
	d := t.TempDir()
	return os.Symlink("target", filepath.Join(d, "probe")) == nil
}

// assertRefused extracts data into a fresh destination beside an "outside" directory, and holds that the copy was
// refused, that nothing is left in the destination, and that nothing outside it changed.
func assertRefused(t *testing.T, data []byte, rules Rules, wantRefused bool) {
	t.Helper()
	root := t.TempDir()
	outside := filepath.Join(root, "outside")
	if err := os.Mkdir(outside, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(outside, "secret"), []byte("keep"), 0o644); err != nil {
		t.Fatal(err)
	}
	dest := filepath.Join(root, "dest")
	err := Extract(bytes.NewReader(data), dest, rules, DefaultLimits)
	if err == nil {
		t.Fatalf("extracted, want a refusal")
	}
	var refused *Refused
	if wantRefused && !errors.As(err, &refused) {
		t.Fatalf("err = %v (%T), want a *Refused", err, err)
	}
	if !strings.Contains(err.Error(), "nothing was copied") {
		t.Errorf("err = %q, which does not say nothing was copied", err)
	}
	left, _ := os.ReadDir(dest)
	if len(left) != 0 {
		var names []string
		for _, e := range left {
			names = append(names, e.Name())
		}
		t.Errorf("the destination holds %v after a refused copy", names)
	}
	rootNow, _ := os.ReadDir(root)
	if len(rootNow) != 2 {
		t.Errorf("the directory around the destination changed: %d entries", len(rootNow))
	}
	if got, _ := os.ReadFile(filepath.Join(outside, "secret")); string(got) != "keep" {
		t.Errorf("a file outside the destination changed: %q", got)
	}
	if outsideNow, _ := os.ReadDir(outside); len(outsideNow) != 1 {
		t.Errorf("something was written outside the destination: %d entries", len(outsideNow))
	}
	if _, err := os.Lstat("/tmp/orbit-sandbox-evil.txt"); err == nil {
		t.Errorf("an absolute path was written")
	}
}

// Every hostile case under every OS's rules, on whatever host runs the test.
func TestHostileTarsAreRefusedUnderEachOSRules(t *testing.T) {
	links := canSymlink(t)
	for _, goos := range []string{"linux", "darwin", "windows"} {
		rules := osRules[goos]
		for _, h := range hostileTars {
			if !h.refusedBy(rules) {
				continue
			}
			t.Run(goos+"/"+h.name, func(t *testing.T) {
				if h.symlinks && !links {
					t.Skip("this host makes no links, and the case is refused only once they are made (see the native test)")
				}
				assertRefused(t, tarOf(t, h.entries...), rules, true)
			})
		}
	}
}

// Every case this OS refuses, under its own rules (RulesFor(runtime.GOOS), which `orbit sandbox cp` uses).
func TestHostileTarsAreRefusedOnThisOS(t *testing.T) {
	rules := RulesFor(runtime.GOOS)
	links := canSymlink(t)
	t.Logf("GOOS=%s rules=%+v links=%v", runtime.GOOS, rules, links)
	ran := 0
	for _, h := range hostileTars {
		if !h.refusedBy(rules) {
			continue
		}
		ran++
		t.Run(h.name, func(t *testing.T) {
			// Without links, a case that needs them fails at the first link it makes: still refused, for that reason.
			assertRefused(t, tarOf(t, h.entries...), rules, !h.symlinks || links)
		})
	}
	want := map[string]int{"linux": 19, "darwin": 22, "windows": 36}[runtime.GOOS]
	if want != 0 && ran != want {
		t.Errorf("%d cases ran on %s, want %d", ran, runtime.GOOS, want)
	}
}

// The rules each OS gets.
func TestRulesForEachOS(t *testing.T) {
	for goos, want := range map[string]Rules{
		"linux":   {},
		"darwin":  {CaseFold: true},
		"windows": {Windows: true, CaseFold: true},
		"freebsd": {},
	} {
		if got := RulesFor(goos); got != want {
			t.Errorf("RulesFor(%s) = %+v, want %+v", goos, got, want)
		}
	}
}

// Linux keeps what only Windows or a case-insensitive file system refuses.
func TestLinuxRulesKeepWindowsOnlyNames(t *testing.T) {
	if runtime.GOOS != "linux" {
		t.Skip("these names are the host's own business elsewhere")
	}
	dest := filepath.Join(t.TempDir(), "dest")
	data := tarOf(t, reg("CON", "1"), reg("nul.txt", "2"), reg(`back\slash`, "3"), reg("Readme", "4"), reg("README", "5"), reg("a:b", "6"))
	if err := Extract(bytes.NewReader(data), dest, RulesFor("linux"), DefaultLimits); err != nil {
		t.Fatalf("extract: %v", err)
	}
	for _, name := range []string{"CON", "nul.txt", `back\slash`, "Readme", "README", "a:b"} {
		if _, err := os.Stat(filepath.Join(dest, name)); err != nil {
			t.Errorf("%s: %v", name, err)
		}
	}
}

// A benign archive comes out whole: directories, files with their modes and times, a link that stays inside, a hard
// link, and the archive's own "./" root skipped.
func TestABenignTarIsExtracted(t *testing.T) {
	links := canSymlink(t)
	entries := []ent{dir("./"), dir("top/"), dir("top/sub/"), reg("top/a.txt", "alpha"), reg("top/sub/b.sh", "#!/bin/sh\n"), hardlink("top/c.txt", "top/a.txt")}
	entries[4].mode = 0o755
	if links {
		entries = append(entries, symlink("top/sub/to-a", "../a.txt"), symlink("top/self", "."))
	}
	dest := filepath.Join(t.TempDir(), "dest")
	if err := Extract(bytes.NewReader(tarOf(t, entries...)), dest, RulesFor(runtime.GOOS), DefaultLimits); err != nil {
		t.Fatalf("extract: %v", err)
	}
	for name, want := range map[string]string{"top/a.txt": "alpha", "top/sub/b.sh": "#!/bin/sh\n", "top/c.txt": "alpha"} {
		got, err := os.ReadFile(filepath.Join(dest, filepath.FromSlash(name)))
		if err != nil || string(got) != want {
			t.Errorf("%s = %q, %v; want %q", name, got, err, want)
		}
	}
	fi, err := os.Stat(filepath.Join(dest, "top", "a.txt"))
	if err != nil || !fi.ModTime().Equal(time.Unix(1_700_000_000, 0)) {
		t.Errorf("a.txt's time: %v %v", fi, err)
	}
	if runtime.GOOS != "windows" {
		// File creation applies the host's umask to the archived mode.
		ref := filepath.Join(t.TempDir(), "ref")
		if err := os.WriteFile(ref, nil, 0o755); err != nil {
			t.Fatal(err)
		}
		want, err := os.Stat(ref)
		if err != nil {
			t.Fatal(err)
		}
		if fi, err := os.Stat(filepath.Join(dest, "top", "sub", "b.sh")); err != nil || fi.Mode().Perm() != want.Mode().Perm() {
			t.Errorf("b.sh's mode: %v %v, want %o", fi, err, want.Mode().Perm())
		}
	}
	if links {
		if got, err := os.ReadFile(filepath.Join(dest, "top", "sub", "to-a")); err != nil || string(got) != "alpha" {
			t.Errorf("the inside link reads %q, %v", got, err)
		}
	}
	left, _ := os.ReadDir(dest)
	if len(left) != 1 || left[0].Name() != "top" {
		t.Errorf("dest holds %v, want only top (no staging left behind)", left)
	}
}

// A copy out never replaces what is already in the destination: the copy is refused and the old file kept.
func TestACopyOutDoesNotReplaceWhatIsThere(t *testing.T) {
	dest := t.TempDir()
	if err := os.WriteFile(filepath.Join(dest, "top"), []byte("mine"), 0o644); err != nil {
		t.Fatal(err)
	}
	err := Extract(bytes.NewReader(tarOf(t, dir("top/"), reg("top/x", "theirs"))), dest, RulesFor(runtime.GOOS), DefaultLimits)
	if err == nil || !strings.Contains(err.Error(), "already there") {
		t.Fatalf("err = %v, want already there", err)
	}
	if got, _ := os.ReadFile(filepath.Join(dest, "top")); string(got) != "mine" {
		t.Errorf("the file there became %q", got)
	}
	if left, _ := os.ReadDir(dest); len(left) != 1 {
		t.Errorf("dest holds %d entries, want 1", len(left))
	}
}

// countingReader counts what was read from an endless source.
type countingReader struct {
	r io.Reader
	n int64
}

func (c *countingReader) Read(p []byte) (int, error) {
	n, err := c.r.Read(p)
	c.n += int64(n)
	return n, err
}

type zeros struct{}

func (zeros) Read(p []byte) (int, error) {
	clear(p)
	return len(p), nil
}

// The byte cap is enforced while the stream is read: an endless file stops at the cap, not at its end.
func TestTheByteCapStopsTheStreamWhileItIsRead(t *testing.T) {
	var hdr bytes.Buffer
	tw := tar.NewWriter(&hdr)
	if err := tw.WriteHeader(&tar.Header{Name: "big", Typeflag: tar.TypeReg, Mode: 0o644, Size: 1 << 40}); err != nil {
		t.Fatal(err)
	}
	src := &countingReader{r: io.MultiReader(bytes.NewReader(hdr.Bytes()), zeros{})}
	dest := filepath.Join(t.TempDir(), "dest")
	limits := Limits{Bytes: 1 << 20, Entries: 10}
	err := Extract(src, dest, RulesFor(runtime.GOOS), limits)
	if err == nil || !strings.Contains(err.Error(), "passed") {
		t.Fatalf("err = %v, want the byte cap", err)
	}
	if src.n > limits.Bytes+1 {
		t.Errorf("read %d bytes of the stream past a cap of %d", src.n, limits.Bytes)
	}
	if left, _ := os.ReadDir(dest); len(left) != 0 {
		t.Errorf("dest holds %d entries after a refused copy", len(left))
	}

	// Many small files past the cap, each one honest about its size, stop there too.
	var many []ent
	for i := 0; i < 64; i++ {
		many = append(many, reg("f"+strings.Repeat("x", i), strings.Repeat("y", 32<<10)))
	}
	src = &countingReader{r: bytes.NewReader(tarOf(t, many...))}
	err = Extract(src, filepath.Join(t.TempDir(), "dest"), RulesFor(runtime.GOOS), Limits{Bytes: 256 << 10, Entries: 1000})
	if err == nil || !strings.Contains(err.Error(), "passed") {
		t.Fatalf("err = %v, want the byte cap", err)
	}
	if src.n > 256<<10+1 {
		t.Errorf("read %d bytes past a cap of %d", src.n, 256<<10)
	}
}

// The entry cap is enforced at the entry that passes it.
func TestTheEntryCapStopsAtTheEntryThatPassesIt(t *testing.T) {
	var many []ent
	for i := 0; i < 11; i++ {
		many = append(many, dir("d"+strings.Repeat("x", i)+"/"))
	}
	dest := filepath.Join(t.TempDir(), "dest")
	err := Extract(bytes.NewReader(tarOf(t, many...)), dest, RulesFor(runtime.GOOS), Limits{Bytes: MaxBytes, Entries: 10})
	if err == nil || !strings.Contains(err.Error(), "more than 10 entries") {
		t.Fatalf("err = %v, want the entry cap", err)
	}
	if left, _ := os.ReadDir(dest); len(left) != 0 {
		t.Errorf("dest holds %d entries after a refused copy", len(left))
	}
}

// A stream that ends with an error after a whole archive (the sandbox's tar-out failed) moves nothing into place.
func TestAStreamThatFailsAfterAWholeArchiveMovesNothing(t *testing.T) {
	data := tarOf(t, reg("x.txt", "x"))
	pr, pw := io.Pipe()
	go func() {
		_, _ = pw.Write(data)
		pw.CloseWithError(errors.New("the copy failed in the sandbox (exit 1)"))
	}()
	dest := filepath.Join(t.TempDir(), "dest")
	if err := Extract(pr, dest, RulesFor(runtime.GOOS), DefaultLimits); err == nil || !strings.Contains(err.Error(), "exit 1") {
		t.Fatalf("err = %v, want the stream's failure", err)
	}
	if left, _ := os.ReadDir(dest); len(left) != 0 {
		t.Errorf("dest holds %d entries", len(left))
	}
}

// Write makes the archive a copy in sends, named from the source's last component, and Extract takes it back whole.
func TestWriteAndExtractRoundTrip(t *testing.T) {
	src := filepath.Join(t.TempDir(), "proj")
	if err := os.MkdirAll(filepath.Join(src, "pkg"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(src, "pkg", "main.go"), []byte("package main\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	var buf bytes.Buffer
	if err := Write(&buf, src, MaxBytes, io.Discard); err != nil {
		t.Fatalf("write: %v", err)
	}
	tr := tar.NewReader(bytes.NewReader(buf.Bytes()))
	var names []string
	for {
		hdr, err := tr.Next()
		if err == io.EOF {
			break
		}
		if err != nil {
			t.Fatal(err)
		}
		names = append(names, hdr.Name)
	}
	if strings.Join(names, ",") != "proj/,proj/pkg/,proj/pkg/main.go" {
		t.Errorf("names = %v", names)
	}
	dest := filepath.Join(t.TempDir(), "out")
	if err := Extract(bytes.NewReader(buf.Bytes()), dest, RulesFor(runtime.GOOS), DefaultLimits); err != nil {
		t.Fatalf("extract: %v", err)
	}
	if got, _ := os.ReadFile(filepath.Join(dest, "proj", "pkg", "main.go")); string(got) != "package main\n" {
		t.Errorf("round trip = %q", got)
	}
	if err := Write(io.Discard, src, 5, io.Discard); err == nil || !strings.Contains(err.Error(), "over 5 bytes") {
		t.Errorf("a copy in over its cap: %v", err)
	}
}
