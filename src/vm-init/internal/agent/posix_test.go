//go:build !windows

package agent

import (
	"archive/tar"
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"orbit/vm-init/internal/wire"
)

// The agent as a macOS guest runs it: POSIX paths and copies that keep links.

func newPosixHarness(t *testing.T) *harness {
	return newHarness(t, func(a *Agent) {
		a.Name, a.Posix, a.HomeDir = "orbit-mac-agent", true, a.Root
		a.WorkDir, a.Shell = filepath.Join(a.Root, "work"), []string{"/bin/sh", "-i"}
	})
}

func (h *harness) sh(script string) *result {
	h.t.Helper()
	return h.do(wire.Request{Op: "run", Argv: []string{"/bin/sh", "-c", script}})
}

func TestPosixWorkingDirectory(t *testing.T) {
	h := newPosixHarness(t)
	home, err := filepath.EvalSymlinks(h.root)
	if err != nil {
		t.Fatal(err)
	}
	pwd := func(cwd string) string {
		r := h.do(wire.Request{Op: "run", Argv: []string{"/bin/pwd", "-P"}, Cwd: cwd})
		return strings.TrimSpace(r.text(wire.KindStdout)) + r.err
	}
	if got := pwd(""); got != home {
		t.Errorf("without a work directory a command starts in %q, want %q", got, home)
	}
	if err := os.MkdirAll(filepath.Join(h.root, "work", "a b"), 0o755); err != nil {
		t.Fatal(err)
	}
	if got := pwd(""); got != home+"/work" {
		t.Errorf("a command starts in %q, want the work directory", got)
	}
	if got := pwd(filepath.Join(h.root, "work", "a b")); got != home+"/work/a b" {
		t.Errorf("cwd gave %q", got)
	}
	for _, bad := range []string{"work", `C:\work`, "~/work", "/a\x00b", "/" + strings.Repeat("a", 4096)} {
		if got := pwd(bad); !strings.Contains(got, "is absolute") {
			t.Errorf("cwd %.20q got %q", bad, got)
		}
	}
}

func TestPosixCopyKeepsLinksAndModes(t *testing.T) {
	h := newPosixHarness(t)
	r := h.sh(`mkdir -p src/sub/empty && cd src && printf alpha > a.txt && printf x > run.sh && chmod 755 run.sh &&
		ln a.txt hard && ln -s a.txt link && ln -s sub dirlink && ln -s /nowhere dangling && printf b > sub/b && chmod 555 sub &&
		touch -h -t 202601020304.05 a.txt run.sh link dirlink dangling sub/b sub/empty sub .`)
	if exitCode(r.exit) != 0 {
		t.Fatalf("preparing: %+v %s", r.exit, r.text(wire.KindStderr))
	}
	t.Cleanup(func() {
		_ = os.Chmod(filepath.Join(h.root, "src", "sub"), 0o755)
		_ = os.Chmod(filepath.Join(h.root, "dst", "src", "sub"), 0o755)
	})
	out := h.do(wire.Request{Op: "tar-out", Path: filepath.Join(h.root, "src")})
	if exitCode(out.exit) != 0 || out.text(wire.KindStderr) != "" {
		t.Fatalf("tar-out: exit %+v, stderr %q", out.exit, out.text(wire.KindStderr))
	}
	dst := filepath.Join(h.root, "dst")
	if in := h.tarIn(dst, []byte(out.text(wire.KindStdout))); exitCode(in.exit) != 0 || in.text(wire.KindStderr) != "" {
		t.Fatalf("tar-in: exit %+v, stderr %q", in.exit, in.text(wire.KindStderr))
	}
	list := func(root string) string {
		var b strings.Builder
		_ = filepath.WalkDir(root, func(p string, _ fs.DirEntry, err error) error {
			if err != nil {
				t.Fatal(err)
			}
			fi, _ := os.Lstat(p)
			rel, _ := filepath.Rel(root, p)
			target, _ := os.Readlink(p)
			var body []byte
			if fi.Mode().IsRegular() {
				body, _ = os.ReadFile(p)
			}
			fmt.Fprintf(&b, "%s %s %s %q %s\n", rel, fi.Mode(), target, body, fi.ModTime().Truncate(time.Second))
			return nil
		})
		return b.String()
	}
	if want, got := list(filepath.Join(h.root, "src")), list(filepath.Join(dst, "src")); got != want {
		t.Fatalf("the copy is\n%s\nwant\n%s", got, want)
	}
	a, _ := os.Stat(filepath.Join(dst, "src", "a.txt"))
	hard, _ := os.Stat(filepath.Join(dst, "src", "hard"))
	if !os.SameFile(a, hard) {
		t.Fatal("the hard link became a file of its own")
	}
}

func TestPosixTarInRefusals(t *testing.T) {
	h := newPosixHarness(t)
	for i, entry := range []string{"../escaped.txt", "a/../../escaped.txt", "/escaped.txt", "a=>../outside", "a=>/etc/hosts"} {
		r := h.tarIn(filepath.Join(h.root, fmt.Sprintf("dst%d", i)), buildTar(t, entry))
		if exitCode(r.exit) != 1 || !strings.Contains(r.text(wire.KindStderr), "is refused") {
			t.Errorf("%s: exit %+v, stderr %q", entry, r.exit, r.text(wire.KindStderr))
		}
	}
	if _, err := os.Lstat(filepath.Join(h.root, "escaped.txt")); err == nil {
		t.Error("an entry was written outside its directory")
	}
	// A name Windows reserves is an ordinary one here, and an entry of an unknown type is skipped.
	var b bytes.Buffer
	tw := tar.NewWriter(&b)
	_ = tw.WriteHeader(&tar.Header{Name: "tty", Typeflag: tar.TypeChar, Mode: 0o600})
	_ = tw.WriteHeader(&tar.Header{Name: "aux.c", Typeflag: tar.TypeReg, Mode: 0o644, Size: 2})
	_, _ = io.WriteString(tw, "ok")
	_ = tw.Close()
	r := h.tarIn(filepath.Join(h.root, "ok"), b.Bytes())
	if got, _ := os.ReadFile(filepath.Join(h.root, "ok", "aux.c")); exitCode(r.exit) != 0 || string(got) != "ok" ||
		!strings.Contains(r.text(wire.KindStderr), "orbit-mac-agent: tty: skipped") {
		t.Errorf("exit %+v, stderr %q, aux.c %q", r.exit, r.text(wire.KindStderr), got)
	}
}

// A guest that has run many commands still answers status in one control message, with the running ones first.
func TestStatusStaysSmall(t *testing.T) {
	h := newPosixHarness(t)
	running := h.collect(h.open(wire.Request{Op: "run", Argv: []string{"/bin/sleep", "600"}}), nil,
		func(r *result) bool { return r.started != nil })
	for i := 0; i < maxStatusCommands+8; i++ {
		h.sh("exit 3")
	}
	r := h.do(wire.Request{Op: "status"})
	var s Status
	if err := json.Unmarshal(r.status, &s); err != nil {
		t.Fatalf("status %s (%s): %v", r.status, r.err, err)
	}
	if s.CommandCount != maxStatusCommands+9 || len(s.Commands) != maxStatusCommands || s.Commands[0].ID != running.started.ID {
		t.Fatalf("%d commands, %d listed, the first %+v", s.CommandCount, len(s.Commands), s.Commands[0])
	}
	if s.Instance == "" || s.Proto != wire.Proto || s.Profile != "win11-dev" {
		t.Fatalf("status %+v", s)
	}
}
