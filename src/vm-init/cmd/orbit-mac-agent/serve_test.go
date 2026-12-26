//go:build !windows

package main

import (
	"archive/tar"
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"orbit/vm-init/internal/agent"
	"orbit/vm-init/internal/ctl"
	"orbit/vm-init/internal/wire"
)

// These tests run every ctl verb against a real serve over its unix socket, as the guest does.

type guest struct {
	t      *testing.T
	home   string
	socket string
	mu     sync.Mutex
	setTo  time.Time
}

func newGuest(t *testing.T) *guest {
	home, err := os.MkdirTemp("", "mac") // t.TempDir's path can pass a socket path's limit
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.RemoveAll(home) })
	g := &guest{t: t, home: home, socket: filepath.Join(home, "s", "ctl.sock")}
	a := agent.New("macos26-dev", "test", filepath.Join(home, "s", "exec"))
	a.Name, a.Posix, a.HomeDir, a.WorkDir, a.Shell = "orbit-mac-agent", true, home, filepath.Join(home, "work"), []string{"/bin/sh", "-i"}
	a.SetTime = func(to time.Time) error {
		g.mu.Lock()
		defer g.mu.Unlock()
		g.setTo = to
		return nil
	}
	go func() { _ = serve(a, g.socket, filepath.Join(home, "s", "redrawing")) }()
	for end := time.Now().Add(10 * time.Second); ; time.Sleep(10 * time.Millisecond) {
		if code, _, _ := g.ctl(nil, "status"); code == 0 {
			return g
		}
		if time.Now().After(end) {
			t.Fatal("serve does not answer")
		}
	}
}

func (g *guest) ctl(stdin io.Reader, args ...string) (int, string, string) {
	if stdin == nil {
		stdin = strings.NewReader("")
	}
	var out, errw bytes.Buffer
	code := ctl.Mac(g.socket).Main(args, stdin, &out, &errw)
	return code, out.String(), errw.String()
}

func record(kind byte, p string) string {
	var b bytes.Buffer
	_ = wire.WriteRecord(&b, kind, []byte(p))
	return b.String()
}

func runRecord(r wire.RunRequest) string {
	b, _ := json.Marshal(r)
	return record(wire.KindControl, string(b))
}

type session struct {
	stdout, stderr string
	started        *wire.Started
	exit           *wire.Ended
	err            string
	ends           []int64 // each record's end, from the attach offset
}

func parse(t *testing.T, out string) (s session) {
	t.Helper()
	r := strings.NewReader(out)
	var off int64
	for {
		kind, p, err := wire.ReadRecord(r, wire.MaxClientFrame)
		if err == io.EOF {
			return s
		}
		if err != nil {
			t.Fatalf("records %q: %v", out, err)
		}
		if kind != wire.KindControl {
			off += wire.RecordHeader + int64(len(p))
			s.ends = append(s.ends, off)
		}
		switch kind {
		case wire.KindStdout:
			s.stdout += string(p)
		case wire.KindStderr:
			s.stderr += string(p)
		case wire.KindControl:
			var m wire.Control
			if err := json.Unmarshal(p, &m); err != nil {
				t.Fatal(err)
			}
			if m.Started != nil {
				s.started, off = m.Started, m.Started.Offset
			}
			if m.Exit != nil {
				s.exit = m.Exit
			}
			s.err += m.Error
		}
	}
}

// held is a client's stdin that stays open after what it holds, as a live client's does.
func held(t *testing.T, s string) io.Reader {
	r, w := io.Pipe()
	t.Cleanup(func() { w.Close() })
	return io.MultiReader(strings.NewReader(s), r)
}

func TestRunWithStdinAndExitCode(t *testing.T) {
	g := newGuest(t)
	in := runRecord(wire.RunRequest{Argv: []string{"/bin/sh", "-c", `cat; echo "$V" >&2; exit 7`}, Env: []string{"V=err"}}) +
		record(wire.KindStdin, "hello ") + record(wire.KindStdin, "there") + record(wire.KindStdin, "")
	code, out, errs := g.ctl(held(t, in), "run", "--frames")
	s := parse(t, out)
	if code != 7 || s.stdout != "hello there" || s.stderr != "err\n" || s.exit == nil || *s.exit.Code != 7 {
		t.Fatalf("code %d, %+v, stderr %q", code, s, errs)
	}
	if code, out, _ := g.ctl(strings.NewReader("junk"), "run", "--frames"); code != ctl.ExitRefused || parse(t, out).err == "" {
		t.Errorf("a run without its request record: code %d, %q", code, out)
	}
	if code, out, _ := g.ctl(strings.NewReader(runRecord(wire.RunRequest{Argv: []string{"x"}, Cwd: `C:\x`})), "run", "--frames"); code != ctl.ExitRefused || !strings.Contains(out, "is absolute") {
		t.Errorf("a Windows cwd: code %d, %q", code, out)
	}
}

func TestShellOnATerminal(t *testing.T) {
	g := newGuest(t)
	in := runRecord(wire.RunRequest{Tty: true, Rows: 33, Cols: 101}) + record(wire.KindStdin, "stty size; exit 4\n")
	code, out, _ := g.ctl(held(t, in), "run", "--frames")
	if s := parse(t, out); code != 4 || !strings.Contains(s.stdout, "33 101") {
		t.Fatalf("code %d, %q", code, s.stdout)
	}
}

func TestDetachAttachAndKill(t *testing.T) {
	g := newGuest(t)
	gate := filepath.Join(g.home, "gate")
	in := runRecord(wire.RunRequest{Argv: []string{"/bin/sh", "-c",
		"echo one; until [ -e " + gate + " ]; do sleep 0.02; done; echo two; exec sleep 600"}})
	pr, pw := io.Pipe()
	var out safeBuffer
	done := make(chan int)
	go func() { done <- ctl.Mac(g.socket).Main([]string{"run", "--frames"}, pr, &out, io.Discard) }()
	_, _ = io.WriteString(pw, in)
	out.wait(t, "one\n")
	pw.Close() // the client goes; its command stays
	if code := <-done; code != ctl.ExitLost {
		t.Fatalf("a client that went away exits %d", code)
	}
	first := parse(t, out.String())
	if err := os.WriteFile(gate, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	id, offset := first.started.ID, first.ends[0]

	var again safeBuffer
	go func() {
		done <- ctl.Mac(g.socket).Main([]string{"attach", "--frames", id, fmt.Sprint(offset)}, held(t, ""), &again, io.Discard)
	}()
	again.wait(t, "two\n")
	if code, _, _ := g.ctl(nil, "attach", "--frames", id, "3"); code != ctl.ExitRefused {
		t.Errorf("an offset inside a record exits %d", code)
	}
	code, killed, _ := g.ctl(nil, "kill", id)
	if code != 0 || !strings.Contains(killed, `"left":0`) {
		t.Fatalf("kill: code %d, %q", code, killed)
	}
	if code := <-done; code != 137 {
		t.Errorf("the attached client of a killed command exits %d", code)
	}
	if s := parse(t, again.String()); s.stdout != "two\n" || s.started.Offset != offset || s.exit.Killed != wire.KilledByCtl {
		t.Fatalf("attached from %d: %+v", offset, s)
	}
	if code, _, errs := g.ctl(nil, "kill", "0123456789abcdef"); code != ctl.ExitRefused || !strings.Contains(errs, "no command") {
		t.Errorf("killing an unknown command: code %d, %q", code, errs)
	}
}

// flood is 4 MiB of stdin records: far more than the sockets and the credit between a client and a command hold, so a
// client that sends it is still sending when a command that does not read it ends.
func flood() string {
	return strings.Repeat(record(wire.KindStdin, strings.Repeat("x", 32<<10)), 128)
}

// A call whose command ends while its client still sends stdin gives the command's own exit code and exit record.
func TestEndWhileTheClientStillSends(t *testing.T) {
	g := newGuest(t)
	const calls = 50
	// It ends once the first of its input has come.
	start := runRecord(wire.RunRequest{Argv: []string{"/bin/sh", "-c", "head -c 1 >/dev/null; echo out; exit 7"}})
	check := func(t *testing.T, call func() (int, string)) {
		lost := 0
		for i := 0; i < calls; i++ {
			code, out := call()
			if s := parse(t, out); code != 7 || s.stdout != "out\n" || s.exit == nil || *s.exit.Code != 7 {
				lost++
				if lost == 1 {
					t.Logf("the first one lost: code %d, %+v", code, s)
				}
			}
		}
		if lost > 0 {
			t.Errorf("%d of %d calls lost the command's end", lost, calls)
		}
		t.Logf("%d of %d calls gave the command's end", calls-lost, calls)
	}
	t.Run("run", func(t *testing.T) {
		check(t, func() (int, string) {
			code, out, _ := g.ctl(held(t, start+flood()), "run", "--frames")
			return code, out
		})
	})
	t.Run("attach", func(t *testing.T) {
		check(t, func() (int, string) {
			_, out, _ := g.ctl(strings.NewReader(start), "run", "--frames") // this client goes once it has started
			s := parse(t, out)
			if s.started == nil {
				t.Fatalf("the command did not start: %q", out)
			}
			code, out, _ := g.ctl(held(t, flood()), "attach", "--frames", s.started.ID, "0")
			return code, out
		})
	})
}

// A client that goes, however it goes, detaches at once and leaves its command running for a later attach.
func TestClientThatGoes(t *testing.T) {
	g := newGuest(t)
	start := runRecord(wire.RunRequest{Argv: []string{"/bin/sh", "-c", "echo out; read line; exit 7"}})
	for _, c := range []struct {
		name string
		call func(t *testing.T) string // its output, once the client has gone
	}{
		{"its stdin ends", func(t *testing.T) string {
			code, out, _ := g.ctl(strings.NewReader(start), "run", "--frames")
			if code != ctl.ExitLost {
				t.Errorf("ctl exits %d", code)
			}
			return out
		}},
		{"its stdout is closed", func(t *testing.T) string {
			out := &closedAfter{n: 1}
			if code := ctl.Mac(g.socket).Main([]string{"run", "--frames"}, held(t, start), out, io.Discard); code != ctl.ExitLost {
				t.Errorf("ctl exits %d", code)
			}
			return out.String()
		}},
		{"ctl dies", func(t *testing.T) string {
			nc, err := net.Dial("unix", g.socket)
			if err != nil {
				t.Fatal(err)
			}
			defer nc.Close()
			conn := &ctl.Stream{Conn: nc}
			if _, err := conn.Write(ctl.Encode(wire.Request{Op: "run", Argv: []string{"/bin/sh", "-c", "echo out; read line; exit 7"}})); err != nil {
				t.Fatal(err)
			}
			p, err := ctl.ReadPacket(conn, make([]byte, ctl.MaxPacket+1))
			if err != nil {
				t.Fatal(err)
			}
			return record(p[0], string(p[1:]))
		}},
	} {
		t.Run(c.name, func(t *testing.T) {
			s := parse(t, c.call(t))
			if s.started == nil || s.exit != nil {
				t.Fatalf("the client that went got %+v", s)
			}
			for end := time.Now().Add(10 * time.Second); ; time.Sleep(5 * time.Millisecond) {
				_, out, _ := g.ctl(nil, "status")
				var st agent.Status
				if err := json.Unmarshal([]byte(out), &st); err != nil {
					t.Fatal(err)
				}
				i := slices.IndexFunc(st.Commands, func(c agent.CommandStatus) bool { return c.ID == s.started.ID })
				if i < 0 || st.Commands[i].State != "running" {
					t.Fatalf("the command did not stay: %s", out)
				}
				if st.Commands[i].Attached == 0 {
					break
				}
				if time.Now().After(end) {
					t.Fatalf("serve did not notice that the client went: %s", out)
				}
			}
			code, out, _ := g.ctl(held(t, record(wire.KindStdin, "go\n")), "attach", "--frames", s.started.ID, "0")
			if a := parse(t, out); code != 7 || a.stdout != "out\n" || a.exit == nil || *a.exit.Code != 7 {
				t.Fatalf("a later attach: code %d, %+v", code, a)
			}
		})
	}
}

// closedAfter is a client's stdout that is closed after n writes.
type closedAfter struct {
	bytes.Buffer
	n int
}

func (c *closedAfter) Write(p []byte) (int, error) {
	if c.n == 0 {
		return 0, io.ErrClosedPipe
	}
	c.n--
	return c.Buffer.Write(p)
}

func TestCopies(t *testing.T) {
	g := newGuest(t)
	big := bytes.Repeat([]byte("0123456789abcdef"), 1<<18) // 4 MiB: past every buffer and credit
	var b bytes.Buffer
	tw := tar.NewWriter(&b)
	_ = tw.WriteHeader(&tar.Header{Name: "tree/", Typeflag: tar.TypeDir, Mode: 0o755})
	_ = tw.WriteHeader(&tar.Header{Name: "tree/big", Typeflag: tar.TypeReg, Mode: 0o600, Size: int64(len(big))})
	_, _ = tw.Write(big)
	_ = tw.WriteHeader(&tar.Header{Name: "tree/link", Typeflag: tar.TypeSymlink, Linkname: "big"})
	_ = tw.Close()
	dst := filepath.Join(g.home, "work")
	if code, _, errs := g.ctl(bytes.NewReader(b.Bytes()), "tar-in", dst); code != 0 {
		t.Fatalf("tar-in: code %d, %q", code, errs)
	}
	code, out, errs := g.ctl(nil, "tar-out", filepath.Join(dst, "tree"))
	if code != 0 {
		t.Fatalf("tar-out: code %d, %q", code, errs)
	}
	seen := map[string]string{}
	for tr := tar.NewReader(strings.NewReader(out)); ; {
		h, err := tr.Next()
		if err == io.EOF {
			break
		}
		if err != nil {
			t.Fatal(err)
		}
		body, _ := io.ReadAll(tr)
		seen[h.Name] = h.Linkname + string(body)
	}
	if len(seen) != 3 || seen["tree/big"] != string(big) || seen["tree/link"] != "big" {
		t.Fatalf("tar-out gave %d entries", len(seen))
	}
	// A refusal reaches the client although most of its archive is still on the way.
	b.Reset()
	tw = tar.NewWriter(&b)
	_ = tw.WriteHeader(&tar.Header{Name: "../out", Typeflag: tar.TypeReg, Mode: 0o600, Size: int64(len(big))})
	_, _ = tw.Write(big)
	_ = tw.Close()
	if code, _, errs := g.ctl(bytes.NewReader(b.Bytes()), "tar-in", dst); code != 1 || !strings.Contains(errs, "is refused") {
		t.Fatalf("an entry outside: code %d, %q", code, errs)
	}
	if code, _, errs := g.ctl(nil, "tar-out", filepath.Join(g.home, "none")); code != 1 || !strings.Contains(errs, "no such file") {
		t.Fatalf("tar-out of nothing: code %d, %q", code, errs)
	}
}

func TestStatusClockAndNetwork(t *testing.T) {
	g := newGuest(t)
	code, out, _ := g.ctl(nil, "status")
	var s agent.Status
	if err := json.Unmarshal([]byte(out), &s); err != nil || code != 0 || s.Profile != "macos26-dev" || s.Instance == "" || s.Proto != 1 {
		t.Fatalf("status: code %d, %q, %v", code, out, err)
	}
	if code, out, errs := g.ctl(nil, "set-time", "2026-12-22T08:00:00.5Z"); code != 0 || !strings.Contains(out, "utc") {
		t.Fatalf("set-time: code %d, %q, %q", code, out, errs)
	}
	g.mu.Lock()
	if g.setTo.UnixMilli() != 1797926400500 {
		t.Errorf("the clock was set to %s", g.setTo)
	}
	g.mu.Unlock()
	code, out, _ = g.ctl(strings.NewReader(`{"blocked":["127.0.0.1:1"],"timeoutMs":200}`), "check-network")
	if code != 0 || !strings.Contains(out, `"ok":true`) {
		t.Fatalf("check-network: code %d, %q", code, out)
	}
	if code, _, _ := g.ctl(strings.NewReader("junk"), "check-network"); code != ctl.ExitRefused {
		t.Errorf("check-network without targets exits %d", code)
	}
}

func TestOnlyOneServe(t *testing.T) {
	g := newGuest(t)
	if _, err := listen(g.socket); err == nil || !strings.Contains(err.Error(), "another") {
		t.Fatalf("a second serve: %v", err)
	}
	if fi, err := os.Stat(g.socket); err != nil || fi.Mode().Perm() != 0o600 {
		t.Fatalf("the socket's mode is %v, %v", fi.Mode(), err)
	}
	code, _, errs := (&guest{t: t, socket: filepath.Join(g.home, "none.sock")}).ctl(nil, "status")
	if code != ctl.ExitLost || !strings.Contains(errs, "orbit-mac-agent: the guest agent is not running") {
		t.Fatalf("no serve: code %d, %q", code, errs)
	}
}

type safeBuffer struct {
	mu sync.Mutex
	b  bytes.Buffer
}

func (s *safeBuffer) Write(p []byte) (int, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.b.Write(p)
}

func (s *safeBuffer) String() string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.b.String()
}

func (s *safeBuffer) wait(t *testing.T, want string) {
	t.Helper()
	for end := time.Now().Add(10 * time.Second); !strings.Contains(s.String(), want); time.Sleep(5 * time.Millisecond) {
		if time.Now().After(end) {
			t.Fatalf("no %q in %q", want, s.String())
		}
	}
}
