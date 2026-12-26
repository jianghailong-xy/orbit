//go:build !windows

package macvm

import (
	"archive/tar"
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"image/png"
	"io"
	"log"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"

	"orbit/vm-init/internal/ctl"
	"orbit/vm-init/internal/wire"
)

// The lab tests run real macOS VMs, on a Mac whose console is unlocked, and are skipped without ORBIT_MACVM_LAB: the
// directory with tart.app, tart-2.42.0, orbit-mac-netfilter, orbit-mac-agent and its plist, tart-home and network.json
// (a wire.NetworkCheck of that Mac's neighbours). In order: TestLabImage makes an image from ORBIT_MACVM_BASE,
// TestLabBake saves its clean state, and the others restore clones of it.

const (
	labImage = "orbit-m3-image"
	labClean = "orbit-m3-clean"
	labVM    = "orbit-m3-vm"
	labFloor = 15 << 30
)

type lab struct {
	*Host
	t    *testing.T
	dir  string
	tart *Tart
}

func newLab(t *testing.T) *lab {
	dir := os.Getenv("ORBIT_MACVM_LAB")
	if dir == "" {
		t.Skip("ORBIT_MACVM_LAB names no lab")
	}
	d, err := NewTart(context.Background(), filepath.Join(dir, "tart.app/Contents/MacOS/tart"),
		filepath.Join(dir, "tart-2.42.0/tart.app/Contents/MacOS/tart"), filepath.Join(dir, "orbit-mac-netfilter"), filepath.Join(dir, "tart-home"))
	if err != nil {
		t.Fatal(err)
	}
	// The Mac is shared, so one VM at a time. The process of a VM that has just ended lives a moment longer.
	for start := time.Now(); exec.Command("/usr/bin/pgrep", "-f", "com.apple.Virtualization.VirtualMachine").Run() == nil; time.Sleep(200 * time.Millisecond) {
		if time.Since(start) > 10*time.Second {
			t.Fatal("another VM runs on this Mac")
		}
	}
	var clean Clean
	if b, err := os.ReadFile(filepath.Join(dir, "clean.json")); err == nil {
		if err := json.Unmarshal(b, &clean); err != nil {
			t.Fatal(err)
		}
	}
	l := &lab{t: t, dir: dir, tart: d, Host: NewHost(d, "macos26-dev", clean, dir, log.New(os.Stdout, "    host: ", log.Lmicroseconds))}
	l.MinFreeBytes = labFloor
	b, err := os.ReadFile(filepath.Join(dir, "network.json"))
	if err == nil {
		err = json.Unmarshal(b, &l.Network)
	}
	if err != nil {
		t.Fatal(err)
	}
	return l
}

// guard stops the named VM and fails the test when the Mac's disk reaches the floor while no Machine watches it.
func (l *lab) guard(name string) {
	stop, low := make(chan struct{}), ^uint64(0)
	var wg sync.WaitGroup
	wg.Add(1)
	go func() {
		defer wg.Done()
		for {
			free, err := l.FreeBytes()
			low = min(low, free)
			if err != nil || free < labFloor {
				l.t.Errorf("stopping %s: %d bytes free, %v", name, free, err)
				l.teardown(name)
				return
			}
			select {
			case <-stop:
				return
			case <-time.After(time.Second):
			}
		}
	}()
	l.t.Cleanup(func() { close(stop); wg.Wait(); l.t.Logf("lowest free disk: %.2f GiB", gib(low)) })
}

func (l *lab) create() *Machine {
	l.t.Helper()
	m, err := l.Create(context.Background(), labVM)
	if err != nil {
		l.t.Fatal(err)
	}
	l.t.Cleanup(func() { _ = m.Stop(context.Background()); l.nothingLeft() })
	return m
}

func (l *lab) nothingLeft() {
	if _, err := os.Stat(filepath.Join(l.dir, "tart-home/vms", labVM)); !errors.Is(err, os.ErrNotExist) {
		l.t.Errorf("the clone is still there: %v", err)
	}
	if out, _ := exec.Command("/usr/bin/pgrep", "-fl", "run "+labVM).Output(); len(out) > 0 {
		l.t.Errorf("processes left: %s", out)
	}
}

// shell runs a script in the guest through Tart's own agent, for a guest that has no orbit-mac-agent yet.
func (l *lab) shell(name, script string, stdin io.Reader) (string, error) {
	cmd := l.tart.command(context.Background(), l.tart.execBin, "exec", "-i", name, "/bin/bash", "-c", script)
	cmd.Stdin = stdin
	out, err := cmd.CombinedOutput()
	return strings.TrimSpace(string(out)), err
}

func (l *lab) mustShell(name, script string, stdin io.Reader) string {
	l.t.Helper()
	out, err := l.shell(name, script, stdin)
	if err != nil {
		l.t.Fatalf("%s: %v: %s", script, err, out)
	}
	return out
}

func TestLabImage(t *testing.T) {
	l, ctx := newLab(t), context.Background()
	base := os.Getenv("ORBIT_MACVM_BASE")
	if base == "" {
		t.Skip("ORBIT_MACVM_BASE names no VM")
	}
	if err := errors.Join(l.checkConsole(ctx), l.checkDisk()); err != nil {
		t.Fatal(err)
	}
	if err := l.tart.Clone(ctx, base, labImage); err != nil {
		t.Fatal(err)
	}
	made := false
	defer func() {
		if !made {
			l.teardown(labImage)
		}
	}()
	_ = os.Remove(filepath.Join(l.dir, "tart-home/vms", labImage, stateFile)) // a base's saved state is not wanted
	l.guard(labImage)
	start := time.Now()
	p, err := l.tart.Run(labImage)
	if err != nil {
		t.Fatal(err)
	}
	for {
		if _, err := l.shell(labImage, "true", nil); err == nil {
			break
		}
		select {
		case <-p.Done():
			t.Fatal(p.Failure())
		case <-time.After(200 * time.Millisecond):
		}
		if time.Since(start) > 3*time.Minute {
			t.Fatal("the base does not boot")
		}
	}
	t.Logf("booted in %s", time.Since(start).Round(100*time.Millisecond))
	for file, to := range map[string]string{"orbit-mac-agent": AgentPath, "org.orbit.mac-agent.plist": "/Library/LaunchAgents/org.orbit.mac-agent.plist"} {
		f, err := os.Open(filepath.Join(l.dir, file))
		if err != nil {
			t.Fatal(err)
		}
		mode := map[bool]string{true: "755", false: "644"}[file == "orbit-mac-agent"]
		l.mustShell(labImage, fmt.Sprintf("sudo mkdir -p $(dirname %[1]s) && sudo tee %[1]s >/dev/null && sudo chown root:wheel %[1]s && sudo chmod %[2]s %[1]s", to, mode), f)
		f.Close()
	}
	t.Log(l.mustShell(labImage, "sw_vers -productVersion; id; ls -l "+AgentPath+" /Library/LaunchAgents; sync; sleep 2; sync", nil))
	if err := l.tart.Stop(ctx, labImage); err != nil {
		t.Fatal(err)
	}
	made = true
}

func TestLabBake(t *testing.T) {
	l := newLab(t)
	image, clean := labImage, labClean
	if name := os.Getenv("ORBIT_MACVM_IMAGE"); name != "" {
		image = name
	}
	if name := os.Getenv("ORBIT_MACVM_CLEAN"); name != "" {
		clean = name
	}
	l.guard(clean)
	start := time.Now()
	c, err := l.Bake(context.Background(), image, clean, 3*time.Minute, 30*time.Second)
	if err != nil {
		t.Fatal(err)
	}
	l.Clean = c
	b, _ := json.Marshal(c)
	if err := os.WriteFile(filepath.Join(l.dir, "clean.json"), b, 0o600); err != nil {
		t.Fatal(err)
	}
	t.Logf("baked %s in %s, 30 s of it settling; state SHA-256 %s", b, time.Since(start).Round(time.Second), l.cleanSum())
}

func (l *lab) cleanSum() string {
	name := l.Clean.Name
	if name == "" {
		name = labClean
	}
	f, err := os.Open(filepath.Join(l.dir, "tart-home/vms", name, stateFile))
	if err != nil {
		l.t.Fatal(err)
	}
	defer f.Close()
	h := sha256.New()
	n, err := io.Copy(h, f)
	if err != nil {
		l.t.Fatal(err)
	}
	return fmt.Sprintf("%s (%d bytes)", hex.EncodeToString(h.Sum(nil)), n)
}

// ctlSession is one run or attach: its records, read as they come.
type ctlSession struct {
	t    *testing.T
	in   *io.PipeWriter
	code chan int
	err  error
	mu   sync.Mutex
	raw  []byte
}

func (s *ctlSession) Write(p []byte) (int, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.raw = append(s.raw, p...)
	return len(p), nil
}

func openCtl(t *testing.T, m *Machine, args ...string) *ctlSession {
	pr, pw := io.Pipe()
	s := &ctlSession{t: t, in: pw, code: make(chan int, 1)}
	go func() {
		code, err := m.Ctl(context.Background(), args, Stdio{In: pr, Out: s, Err: os.Stdout})
		s.err = err
		s.code <- code
	}()
	return s
}

func (s *ctlSession) send(kind byte, p []byte) { _ = wire.WriteRecord(s.in, kind, p) }

func startRun(t *testing.T, m *Machine, r wire.RunRequest) *ctlSession {
	s := openCtl(t, m, "run", "--frames")
	b, _ := json.Marshal(r)
	s.send(wire.KindControl, b)
	return s
}

type records struct {
	stdout, stderr string
	started        *wire.Started
	exit           *wire.Ended
	firstEnd       int64 // where the first record of output ends
	err            string
}

func (s *ctlSession) records() (r records) {
	s.mu.Lock()
	in := bytes.NewReader(s.raw)
	s.mu.Unlock()
	for {
		kind, p, err := wire.ReadRecord(in, wire.MaxClientFrame)
		if err != nil {
			return r
		}
		switch kind {
		case wire.KindStdout:
			r.stdout += string(p)
		case wire.KindStderr:
			r.stderr += string(p)
		default:
			var c wire.Control
			_ = json.Unmarshal(p, &c)
			if c.Started != nil {
				r.started = c.Started
			}
			if c.Exit != nil {
				r.exit = c.Exit
			}
			r.err += c.Error
			continue
		}
		if r.firstEnd == 0 {
			r.firstEnd = r.started.Offset + wire.RecordHeader + int64(len(p))
		}
	}
}

func (s *ctlSession) until(want string) records {
	s.t.Helper()
	for end := time.Now().Add(30 * time.Second); ; time.Sleep(20 * time.Millisecond) {
		if r := s.records(); strings.Contains(r.stdout, want) {
			return r
		} else if time.Now().After(end) {
			s.t.Fatalf("no %q in %+v", want, r)
		}
	}
}

func (s *ctlSession) exit() (int, records) {
	s.t.Helper()
	select {
	case code := <-s.code:
		return code, s.records()
	case <-time.After(60 * time.Second):
		s.t.Fatalf("the call does not end: %+v", s.records())
	}
	return 0, records{}
}

// sh runs a script to its end and returns its output.
func sh(t *testing.T, m *Machine, script string) string {
	t.Helper()
	s := startRun(t, m, wire.RunRequest{Argv: []string{"/bin/bash", "-lc", script}})
	code, r := s.exit()
	if code != 0 || s.err != nil {
		t.Fatalf("%s: code %d, %v, %+v", script, code, s.err, r)
	}
	return strings.TrimSpace(r.stdout)
}

// TestLabVerbs is the acceptance: every ctl verb through `tart exec -i` against a VM restored from the clean state.
func TestLabVerbs(t *testing.T) {
	l, ctx := newLab(t), context.Background()
	before := l.cleanSum()
	m := l.create()

	t.Run("status", func(t *testing.T) {
		var out bytes.Buffer
		code, err := m.Ctl(ctx, []string{"status"}, Stdio{Out: &out})
		if code != 0 || err != nil || !strings.Contains(out.String(), l.Clean.Instance) {
			t.Fatalf("code %d, %v, %s", code, err, out.String())
		}
		t.Logf("%s", out.String())
	})
	t.Run("run with stdin and exit code", func(t *testing.T) {
		s := startRun(t, m, wire.RunRequest{Argv: []string{"/bin/bash", "-lc", `cat; echo "to stderr" >&2; exit 7`}})
		s.send(wire.KindStdin, []byte("from the host's stdin"))
		s.send(wire.KindStdin, nil)
		code, r := s.exit()
		if code != 7 || r.stdout != "from the host's stdin" || r.stderr != "to stderr\n" || r.exit == nil || *r.exit.Code != 7 {
			t.Fatalf("code %d, %+v", code, r)
		}
		t.Logf("exit %d, stdout %q, stderr %q", code, r.stdout, r.stderr)
	})
	t.Run("run on a terminal", func(t *testing.T) {
		s := startRun(t, m, wire.RunRequest{Tty: true, Rows: 33, Cols: 101})
		s.send(wire.KindStdin, []byte("stty size; pwd; exit 4\n"))
		if code, r := s.exit(); code != 4 || !strings.Contains(r.stdout, "33 101") {
			t.Fatalf("code %d, %q", code, r.stdout)
		}
	})
	t.Run("attach from an offset, then kill", func(t *testing.T) {
		s := startRun(t, m, wire.RunRequest{Argv: []string{"/bin/bash", "-c",
			`echo one; until [ -e /tmp/m3-gate ]; do sleep 0.1; done; echo two; perl -MPOSIX -e 'setsid; sleep 600' & echo "child $!"; wait`}})
		first := s.until("one\n")
		s.in.Close() // the client goes; the command stays
		if code, _ := s.exit(); code != 255 {
			t.Errorf("a client that went exits %d", code)
		}
		sh(t, m, "touch /tmp/m3-gate")
		again := openCtl(t, m, "attach", "--frames", first.started.ID, fmt.Sprint(first.firstEnd))
		child := strings.Fields(again.until("child ").stdout)[2]
		var out bytes.Buffer
		code, err := m.Ctl(ctx, []string{"kill", first.started.ID}, Stdio{Out: &out})
		if code != 0 || err != nil || !strings.Contains(out.String(), `"left":0`) {
			t.Fatalf("kill: code %d, %v, %s", code, err, out.String())
		}
		code, r := again.exit()
		if code != 137 || strings.Contains(r.stdout, "one") || r.exit.Killed != wire.KilledByCtl {
			t.Fatalf("attached: code %d, %+v", code, r)
		}
		if left := sh(t, m, "ps -p "+child+" -o pid= || true"); left != "" {
			t.Errorf("the detached child %s outlived the kill", child)
		}
		t.Logf("attached at %d: %q, killed: %s", first.firstEnd, r.stdout, strings.TrimSpace(out.String()))
	})
	t.Run("tar-in and tar-out of a directory", func(t *testing.T) {
		src := t.TempDir()
		tree := filepath.Join(src, "tree")
		if err := errors.Join(os.MkdirAll(filepath.Join(tree, "sub/empty"), 0o755), os.WriteFile(filepath.Join(tree, "run.sh"), []byte("echo ran"), 0o755),
			os.WriteFile(filepath.Join(tree, "sub/a b.txt"), []byte("alpha"), 0o644), os.Symlink("sub/a b.txt", filepath.Join(tree, "link"))); err != nil {
			t.Fatal(err)
		}
		pack := exec.Command("tar", "-C", src, "-cf", "-", "tree")
		pack.Env = append(os.Environ(), "COPYFILE_DISABLE=1") // or macOS's tar adds a ._ file for every extended attribute
		archive, err := pack.Output()
		if err != nil {
			t.Fatal(err)
		}
		var out, errw bytes.Buffer
		if code, err := m.Ctl(ctx, []string{"tar-in", "/tmp/m3-in"}, Stdio{In: bytes.NewReader(archive), Err: &errw}); code != 0 || err != nil {
			t.Fatalf("tar-in: code %d, %v, %s", code, err, errw.String())
		}
		if got := sh(t, m, "cd /tmp/m3-in/tree && ./run.sh && cat link && ls -d sub/empty"); got != "ran\nalphasub/empty" {
			t.Fatalf("in the guest: %q", got)
		}
		if code, err := m.Ctl(ctx, []string{"tar-out", "/tmp/m3-in/tree"}, Stdio{Out: &out, Err: &errw}); code != 0 || err != nil {
			t.Fatalf("tar-out: code %d, %v, %s", code, err, errw.String())
		}
		back := t.TempDir()
		untar := exec.Command("tar", "-C", back, "-xf", "-")
		untar.Stdin = &out
		if b, err := untar.CombinedOutput(); err != nil {
			t.Fatalf("%v: %s", err, b)
		}
		if b, err := exec.Command("diff", "-r", tree, filepath.Join(back, "tree")).CombinedOutput(); err != nil {
			t.Fatalf("the copy differs: %s", b)
		}
		if to, _ := os.Readlink(filepath.Join(back, "tree/link")); to != "sub/a b.txt" {
			t.Errorf("the link came back as %q", to)
		}
	})
	t.Run("a copy past 64 MiB", func(t *testing.T) {
		const size = 300 << 20
		sum := sha256.New()
		pr, pw := io.Pipe()
		go func() {
			tw := tar.NewWriter(pw)
			_ = tw.WriteHeader(&tar.Header{Name: "big", Typeflag: tar.TypeReg, Mode: 0o644, Size: size})
			_, err := io.CopyN(io.MultiWriter(tw, sum), rand.Reader, size)
			pw.CloseWithError(errors.Join(err, tw.Close()))
		}()
		start := time.Now()
		if code, err := m.Ctl(ctx, []string{"tar-in", "/tmp/m3-big"}, Stdio{In: pr, Err: os.Stdout}); code != 0 || err != nil {
			t.Fatalf("tar-in: code %d, %v", code, err)
		}
		in := time.Since(start)
		pr, pw = io.Pipe()
		start = time.Now()
		go func() {
			code, err := m.Ctl(ctx, []string{"tar-out", "/tmp/m3-big/big"}, Stdio{Out: pw, Err: os.Stdout})
			if code != 0 && err == nil {
				err = fmt.Errorf("tar-out exited %d", code)
			}
			pw.CloseWithError(err)
		}()
		back := sha256.New()
		tr := tar.NewReader(pr)
		if _, err := tr.Next(); err != nil {
			t.Fatal(err)
		}
		if _, err := io.Copy(back, tr); err != nil {
			t.Fatal(err)
		}
		if _, err := io.Copy(io.Discard, pr); err != nil {
			t.Fatal(err)
		}
		if !bytes.Equal(sum.Sum(nil), back.Sum(nil)) {
			t.Fatal("the bytes that came back differ")
		}
		rate := func(d time.Duration) string { return fmt.Sprintf("%.0f MB/s", size/1e6/d.Seconds()) }
		t.Logf("300 MiB: in %s, out %s, same SHA-256", rate(in), rate(time.Since(start)))
		sh(t, m, "rm -r /tmp/m3-big")
	})
	t.Run("screenshot and ip", func(t *testing.T) {
		start := time.Now()
		png, err := m.Screenshot(ctx, nil)
		if err != nil {
			t.Fatal(err)
		}
		t.Logf("%d bytes of PNG in %s", len(png), time.Since(start).Round(10*time.Millisecond))
		_ = os.WriteFile(filepath.Join(l.dir, "screenshot.png"), png, 0o600)
		ip, err := l.tart.IP(ctx, labVM)
		if err != nil {
			t.Fatal(err)
		}
		t.Logf("guest address %s", ip)
	})
	t.Run("set-time", func(t *testing.T) {
		if out, err := l.shell(labVM, "sudo -n "+AgentPath+" __set-clock 2026-01-02T03:04:00Z && date -u", nil); err != nil {
			t.Fatalf("%v: %s", err, out)
		}
		_, wrong, err := l.status(ctx, labVM)
		if err != nil {
			t.Fatal(err)
		}
		var pr proof
		if err := l.setClock(ctx, labVM, &pr); err != nil {
			t.Fatal(err)
		}
		t.Logf("%s off, then %.0f ms after set-time", wrong.Round(time.Second), pr.SkewAfterMs)
	})
	if err := m.Stop(ctx); err != nil {
		t.Fatal(err)
	}
	if after := l.cleanSum(); after != before {
		t.Errorf("the clean state changed from %s to %s", before, after)
	} else {
		t.Logf("clean state unchanged: %s", after)
	}
}

// TestLabExecEnds calls ctl many times, without input and with input that a command leaves unread or that never ends, and
// expects each command's own code.
func TestLabExecEnds(t *testing.T) {
	l, ctx := newLab(t), context.Background()
	l.create()
	var archive bytes.Buffer
	tw := tar.NewWriter(&archive)
	_ = tw.WriteHeader(&tar.Header{Name: "f", Typeflag: tar.TypeReg, Mode: 0o644, Size: 2})
	_, _ = tw.Write([]byte("hi"))
	_ = tw.Close()
	request := func(script string) []byte {
		var b bytes.Buffer
		p, _ := json.Marshal(wire.RunRequest{Argv: []string{"/bin/bash", "-c", script}})
		_ = wire.WriteRecord(&b, wire.KindControl, p)
		return b.Bytes()
	}
	unread := bytes.NewBuffer(request("echo done; exit 7"))
	for i := 0; i < 128; i++ {
		_ = wire.WriteRecord(unread, wire.KindStdin, make([]byte, 32<<10))
	}
	network, _ := json.Marshal(wire.NetworkCheck{})
	endless, w := io.Pipe()
	defer w.Close() // or a call's copy of it never ends
	for _, tc := range []struct {
		name string
		n    int
		args []string
		in   func() io.Reader // nil is no input
		code int
	}{
		{"status", 200, []string{"status"}, nil, 0},
		{"status with an input that ends", 50, []string{"status"}, func() io.Reader { return strings.NewReader("") }, 0},
		{"status with an input that never ends", 20, []string{"status"}, func() io.Reader { return endless }, 0},
		{"check-network", 50, []string{"check-network"}, func() io.Reader { return bytes.NewReader(network) }, 0},
		{"tar-in", 50, []string{"tar-in", "/tmp/m3-ends"}, func() io.Reader { return bytes.NewReader(archive.Bytes()) }, 0},
		{"run whose client stays", 50, []string{"run", "--frames"}, func() io.Reader {
			return io.MultiReader(bytes.NewReader(request("echo done; exit 7")), endless) // for ctl, a run's client goes with its stdin
		}, 7},
		{"run that leaves 4 MiB unread", 50, []string{"run", "--frames"}, func() io.Reader {
			return io.MultiReader(bytes.NewReader(unread.Bytes()), endless)
		}, 7},
	} {
		t.Run(tc.name, func(t *testing.T) {
			start, bad, lost := time.Now(), 0, 0
			for i := 0; i < tc.n; i++ {
				var out, errw bytes.Buffer
				stdio := Stdio{Out: &out, Err: &errw}
				if tc.in != nil {
					stdio.In = tc.in()
				}
				code, err := l.tart.Exec(ctx, labVM, tc.args, stdio)
				whole := tc.args[0] != "run" || bytes.Contains(out.Bytes(), []byte(`"exit"`))
				if code == ctl.ExitLost && !whole {
					lost++ // ctl's own answer: it can miss the end of a command while it still sends input (research doc, M4b)
					continue
				}
				if code != tc.code || err != nil || !whole {
					if bad++; bad <= 3 {
						t.Errorf("call %d: code %d, %v, %d bytes out, %q", i, code, err, out.Len(), errw.String())
					}
				}
			}
			if lost > 0 {
				t.Errorf("ctl lost %d calls", lost)
			}
			t.Logf("%d of %d calls as expected, %d that ctl lost, %s each", tc.n-bad-lost, tc.n, lost, (time.Since(start) / time.Duration(tc.n)).Round(time.Millisecond))
		})
	}
}

// TestLabCreates restores the clean state again and again. Each guest leaves a file and a process, which the next has not.
func TestLabCreates(t *testing.T) {
	l := newLab(t)
	before := l.cleanSum()
	for i := 1; i <= 6; i++ {
		m, err := l.Create(context.Background(), labVM)
		if err != nil {
			t.Fatalf("create %d: %v", i, err)
		}
		left := sh(t, m, "ls ~/m3-left /tmp/m3-left 2>/dev/null; pgrep -f 'sleep 98765'; true")
		if left != "" {
			t.Errorf("create %d found %q", i, left)
		}
		sh(t, m, "touch ~/m3-left /tmp/m3-left; perl -MPOSIX -e 'exit if fork; setsid; exec \"sleep\", \"98765\"' >/dev/null 2>&1 </dev/null; sleep 0.5; pgrep -f 'sleep 98765' && ls ~/m3-left")
		if err := m.Stop(context.Background()); err != nil {
			t.Fatal(err)
		}
		l.nothingLeft()
		t.Logf("create %d: no file or process of an earlier one", i)
	}
	if after := l.cleanSum(); after != before {
		t.Errorf("the clean state changed from %s to %s", before, after)
	} else {
		t.Logf("clean state unchanged: %s", after)
	}
}

// TestLabAwake moves a restored guest's clock on by a day and a half, as a clean state that old does, and expects the
// screen neither to sleep nor to lock.
func TestLabAwake(t *testing.T) {
	l := newLab(t)
	m := l.create()
	settings := "pmset -g custom | awk '$1 ~ /^(displaysleep|sleep|disksleep)$/ {print $1, $2}' | sort | xargs; " +
		"defaults -currentHost read com.apple.screensaver idleTime; sysadminctl -screenLock status 2>&1 | sed 's/.*] //'; stat -f %Su /dev/console"
	const want = "disksleep 0 displaysleep 0 sleep 0\n0\nscreenLock is off\norbit"
	if got := sh(t, m, settings); got != want {
		t.Errorf("after the restore: %q", got)
	}
	l.jump()
	time.Sleep(10 * time.Second)
	if got := sh(t, m, settings); got != want {
		t.Errorf("after the jump: %q", got)
	}
}

// A screenshot as the create returns, with no extra clock jump. ORBIT_MACVM_CLEAN_MIN_AGE can require an old clean state.
func TestLabScreenshotAfterCreate(t *testing.T) {
	l := newLab(t)
	l.guard(labVM)
	if value := os.Getenv("ORBIT_MACVM_CLEAN_MIN_AGE"); value != "" {
		minAge, err := time.ParseDuration(value)
		if err != nil {
			t.Fatal(err)
		}
		fi, err := os.Stat(filepath.Join(l.dir, "tart-home/vms", l.Clean.Name, stateFile))
		if err != nil {
			t.Fatal(err)
		}
		age := time.Since(fi.ModTime()).Round(time.Second)
		t.Logf("clean state saved %s, %s old", fi.ModTime().UTC().Format(time.RFC3339), age)
		if age < minAge {
			t.Fatalf("the clean state is %s old, less than %s", age, minAge)
		}
	}
	m := l.create()
	screenshotNow(t, m)
}

// TestLabScreenshotTimeline measures the desktop drawing after one restore, keeping every capture in a directory named by
// ORBIT_MACVM_SCREENSHOT_TIMELINE. It stops once a later capture has the complete desktop.
func TestLabScreenshotTimeline(t *testing.T) {
	dir := os.Getenv("ORBIT_MACVM_SCREENSHOT_TIMELINE")
	if dir == "" {
		t.Skip("ORBIT_MACVM_SCREENSHOT_TIMELINE names no output directory")
	}
	l := newLab(t)
	l.guard(labVM)
	m := l.create()
	start := time.Now()
	for i, at := range []time.Duration{0, time.Second, 2 * time.Second, 4 * time.Second, 8 * time.Second, 16 * time.Second} {
		if wait := at - time.Since(start); wait > 0 {
			time.Sleep(wait)
		}
		shot, err := m.Screenshot(context.Background(), nil)
		if err != nil {
			t.Fatalf("screenshot %d: %v; display: %s", i, err, sh(t, m, displayState))
		}
		image, err := png.Decode(bytes.NewReader(shot))
		if err != nil {
			t.Fatalf("screenshot %d is not a valid PNG: %v", i, err)
		}
		if err := os.WriteFile(filepath.Join(dir, fmt.Sprintf("%02d.png", i)), shot, 0o600); err != nil {
			t.Fatal(err)
		}
		t.Logf("%s after create: %d bytes, %dx%d", time.Since(start).Round(time.Millisecond), len(shot), image.Bounds().Dx(), image.Bounds().Dy())
		if fault := desktopFault(t, image); fault != "" {
			t.Errorf("screenshot %d: %s", i, fault)
		} else if i > 0 {
			break
		}
	}
}

// The same capture after a deliberate one-hour jump is the control for the 36-hour case.
func TestLabScreenshotAfterSmallJump(t *testing.T) {
	l := newLab(t)
	l.guard(labVM)
	m := l.create()
	l.jumpBy(time.Hour)
	screenshotNow(t, m)
}

func screenshotNow(t *testing.T, m *Machine) {
	t.Helper()
	start := time.Now()
	var note strings.Builder
	shot, err := m.Screenshot(context.Background(), &note)
	if err != nil {
		t.Fatalf("screenshot: %v; display: %s", err, sh(t, m, displayState))
	}
	took := time.Since(start).Round(time.Millisecond)
	image, err := png.Decode(bytes.NewReader(shot))
	if err != nil {
		t.Fatalf("the screenshot is not a valid PNG: %v", err)
	}
	if path := os.Getenv("ORBIT_MACVM_SCREENSHOT_FILE"); path != "" {
		if err := os.WriteFile(path, shot, 0o600); err != nil {
			t.Fatal(err)
		}
	}
	t.Logf("%d bytes of valid PNG, %dx%d, in %s; display: %s", len(shot), image.Bounds().Dx(), image.Bounds().Dy(),
		took, sh(t, m, displayState))
	if fault := desktopFault(t, image); fault != "" || note.Len() > 0 {
		t.Errorf("%s %s", fault, note.String())
	}
}

// TestLabScreenshotDock hides the Dock and then ends it. Setting the clock is what tells the agent of a restore, so the first
// screenshot after it may wait for the desktop, up to the agent's limit of 20 s and then with a note. A later one never does.
func TestLabScreenshotDock(t *testing.T) {
	l, ctx := newLab(t), context.Background()
	m := l.create()
	for _, c := range []struct {
		name, script string
		limit        bool
	}{
		{"hidden", "defaults write com.apple.dock autohide -bool true; killall Dock; sleep 3", false},
		{"not running", "launchctl bootout gui/$(id -u)/com.apple.Dock.agent; sleep 3; ! pgrep -x Dock", true},
	} {
		sh(t, m, c.script)
		if err := l.setClock(ctx, labVM, &proof{}); err != nil {
			t.Fatal(err)
		}
		restored := time.Now()
		for _, later := range []bool{false, true} {
			if later {
				time.Sleep(time.Until(restored.Add(21 * time.Second)))
			}
			var note strings.Builder
			start := time.Now()
			if _, err := m.Screenshot(ctx, &note); err != nil {
				t.Fatal(err)
			}
			took := time.Since(start)
			t.Logf("Dock %s, %.1f s after the restore: %.2f s %s", c.name, start.Sub(restored).Seconds(), took.Seconds(), note.String())
			if waited := took > 10*time.Second; waited != (c.limit && !later) || waited != (note.Len() > 0) {
				t.Errorf("Dock %s: waited %v, said %q", c.name, waited, note.String())
			}
		}
	}
}

const displayState = `pmset -g powerstate IODisplayWrangler 2>&1; python3 -c 'import ctypes; c = ctypes.CDLL("/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics"); c.CGMainDisplayID.restype = ctypes.c_uint32; d = c.CGMainDisplayID(); c.CGDisplayIsAsleep.argtypes = [ctypes.c_uint32]; c.CGDisplayIsOnline.argtypes = [ctypes.c_uint32]; print("display", d, "online", c.CGDisplayIsOnline(d), "asleep", c.CGDisplayIsAsleep(d))' 2>&1; system_profiler SPDisplaysDataType 2>/dev/null | sed -n '/Display Asleep/p;/Resolution/p'; true`

// Screenshots right after the clock moved on 36 hours, as it does in a clean state that waited that long.
func TestLabScreenshotAfterJump(t *testing.T) {
	l := newLab(t)
	l.guard(labVM)
	m := l.create()
	l.jump()
	start := time.Now()
	for i := 0; i < 10; i++ {
		at := time.Since(start).Round(100 * time.Millisecond)
		if _, err := m.Screenshot(context.Background(), nil); err != nil {
			t.Errorf("screenshot %d, %s after the jump: %v; display: %s", i, at, err, sh(t, m, displayState))
		}
		time.Sleep(time.Second)
	}
	t.Logf("display after the 36-hour jump: %s", sh(t, m, displayState))
}

func (l *lab) jump() {
	l.jumpBy(36 * time.Hour)
}

func (l *lab) jumpBy(d time.Duration) {
	l.mustShell(labVM, "sudo -n "+AgentPath+" __set-clock "+time.Now().Add(d).UTC().Format(time.RFC3339), nil)
}

// TestLabReset replaces a used guest: the files, commands and calls of the old one are gone, and the heartbeat holds under
// a full CPU load before that.
func TestLabReset(t *testing.T) {
	l, ctx := newLab(t), context.Background()
	m := l.create()
	sh(t, m, "echo used > /tmp/m3-used")
	load := startRun(t, m, wire.RunRequest{Argv: []string{"/bin/bash", "-c", "for i in 1 2 3 4 5 6 7 8; do yes > /dev/null & done; echo busy; wait"}})
	load.until("busy")
	worst := time.Duration(0)
	for i := 0; i < 20; i++ {
		start := time.Now()
		if _, _, err := l.status(ctx, labVM); err != nil {
			t.Error(err)
		}
		worst = max(worst, time.Since(start))
		time.Sleep(800 * time.Millisecond)
	}
	if s := m.State(); !s.Ready {
		t.Fatalf("under load: %+v", s)
	}
	t.Logf("8 busy loops on 4 vCPU: the slowest of 20 status calls took %s", worst.Round(time.Millisecond))
	start := time.Now()
	if err := m.Reset(ctx, strings.Repeat("ab", 16)); err != nil {
		t.Fatal(err)
	}
	t.Logf("reset in %s", time.Since(start).Round(10*time.Millisecond))
	if <-load.code; !errors.Is(load.err, Fenced{wire.KilledReset}) {
		t.Errorf("the live call ended with %v", load.err)
	}
	if got := sh(t, m, "ls /tmp/m3-used 2>&1 | grep -c 'No such file'; pgrep -x yes || echo no-yes"); got != "1\nno-yes" {
		t.Errorf("after the reset: %q", got)
	}
}

// TestLabWatchdog breaks a real machine in each way the driver must notice.
func TestLabWatchdog(t *testing.T) {
	pidOf := func(t *testing.T, pattern string) int {
		out, err := exec.Command("/usr/bin/pgrep", "-f", pattern).Output()
		pid, aerr := strconv.Atoi(strings.TrimSpace(string(out)))
		if err != nil || aerr != nil {
			t.Fatalf("pgrep %s: %q, %v", pattern, out, err)
		}
		return pid
	}
	for _, tc := range []struct {
		want string
		do   func(t *testing.T, l *lab)
	}{
		{HelperExit, func(t *testing.T, _ *lab) {
			_ = syscall.Kill(pidOf(t, "^[^ ]*orbit-mac-netfilter -- .*"+labVM), syscall.SIGKILL)
		}},
		{VMExit, func(t *testing.T, _ *lab) { _ = syscall.Kill(pidOf(t, "^[^ ]*MacOS/tart run "+labVM), syscall.SIGKILL) }},
		{AgentOffline, func(t *testing.T, l *lab) { l.mustShell(labVM, "pkill -9 -f 'orbit-mac-agent serve'", nil) }},
	} {
		t.Run(tc.want, func(t *testing.T) {
			l := newLab(t)
			m := l.create()
			start := time.Now()
			tc.do(t, l)
			select {
			case <-m.Done():
			case <-time.After(40 * time.Second):
				t.Fatal("nothing noticed")
			}
			s := m.State()
			if s.Failure == nil || s.Failure.Reason != tc.want {
				t.Fatalf("got %+v, %v", s, s.Failure)
			}
			t.Logf("%v, %s after the cause", s.Failure, time.Since(start).Round(100*time.Millisecond))
			l.nothingLeft()
		})
	}
}

// TestLabUnconfined names a public address as private, which the guest then does reach.
func TestLabUnconfined(t *testing.T) {
	l := newLab(t)
	l.Network.Blocked = append(l.Network.Blocked, "1.1.1.1:443")
	_, err := l.Create(context.Background(), labVM)
	if reason(err) != NetworkUnconfined || !strings.Contains(err.Error(), "1.1.1.1:443") {
		t.Fatalf("got %v", err)
	}
	t.Log(err)
	l.nothingLeft()
}

// TestLabLocked waits, up to ORBIT_MACVM_LOCK_WAIT, for the console to lock by itself. A create is then refused and nothing
// is cloned.
func TestLabLocked(t *testing.T) {
	l, ctx := newLab(t), context.Background()
	limit, err := time.ParseDuration(os.Getenv("ORBIT_MACVM_LOCK_WAIT"))
	if err != nil {
		t.Skip("ORBIT_MACVM_LOCK_WAIT names no time")
	}
	for end := time.Now().Add(limit); ; time.Sleep(2 * time.Second) {
		locked, err := ConsoleIsLocked(ctx)
		if err != nil {
			t.Fatal(err)
		}
		if locked {
			break
		}
		if time.Now().After(end) {
			t.Fatal("the console did not lock")
		}
	}
	out, _ := exec.Command("/bin/sh", "-c", "ioreg -n Root -d1 -a | grep -A1 IOConsoleLocked").Output()
	t.Logf("ioreg: %s", strings.Join(strings.Fields(string(out)), ""))
	start := time.Now()
	m, err := l.Create(ctx, labVM)
	if m != nil || reason(err) != ConsoleLocked {
		t.Fatalf("got %v", err)
	}
	t.Logf("refused in %s: %v", time.Since(start).Round(time.Millisecond), err)
	l.nothingLeft()
}
