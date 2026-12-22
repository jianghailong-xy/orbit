package agent

import (
	"archive/tar"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"testing"
	"time"

	"orbit/vm-init/internal/mux"
	"orbit/vm-init/internal/wire"
)

// These tests drive the agent the way PID 1 does, over a mux connection, and run on Linux and on Windows. The test
// binary is also the guest's commands: with helperEnv set it acts out one of runHelper's modes.

const (
	helperEnv = "ORBIT_AGENT_TEST_HELPER"
	gateEnv   = "ORBIT_AGENT_TEST_GATE"
	bytesEnv  = "ORBIT_AGENT_TEST_BYTES"
)

func TestMain(m *testing.M) {
	if mode := os.Getenv(helperEnv); mode != "" {
		os.Exit(runHelper(mode))
	}
	os.Exit(m.Run())
}

func runHelper(mode string) int {
	switch mode {
	case "print":
		fmt.Fprint(os.Stdout, "out\n")
		fmt.Fprint(os.Stderr, "err\n")
		return 3
	case "echo":
		_, _ = io.Copy(os.Stdout, os.Stdin)
		fmt.Fprint(os.Stdout, "stdin ended\n")
		return 0
	case "gate":
		fmt.Fprint(os.Stdout, "first\n")
		for {
			if _, err := os.Stat(os.Getenv(gateEnv)); err == nil {
				break
			}
			time.Sleep(20 * time.Millisecond)
		}
		fmt.Fprint(os.Stdout, "second\n")
		return 0
	case "tree", "tree-detached":
		child := exec.Command(os.Args[0])
		if mode == "tree-detached" {
			detach(child)
		}
		child.Env = append(os.Environ(), helperEnv+"=sleep")
		if err := child.Start(); err != nil {
			fmt.Fprintln(os.Stderr, err)
			return 1
		}
		fmt.Fprintf(os.Stdout, "child %d\n", child.Process.Pid)
		time.Sleep(time.Hour)
	case "sleep":
		time.Sleep(time.Hour)
	case "big":
		n, _ := strconv.Atoi(os.Getenv(bytesEnv))
		buf := bytes.Repeat([]byte("x"), 4096)
		for n > 0 {
			k := min(n, len(buf))
			_, _ = os.Stdout.Write(buf[:k])
			n -= k
		}
		return 0
	case "args":
		b, _ := json.Marshal(os.Args[1:])
		fmt.Fprintf(os.Stdout, "%s\n", b)
		return 0
	case "tty":
		fmt.Fprintf(os.Stdout, "tty:%v\n", stdoutIsTerminal())
		return 0
	}
	return 99
}

type harness struct {
	t    *testing.T
	a    *Agent
	c    *mux.Conn
	root string
	call uint64
}

func newHarness(t *testing.T, tune func(a *Agent)) *harness {
	t.Helper()
	root := t.TempDir()
	if runtime.GOOS == "darwin" { // its temporary directory is behind /var, a symbolic link
		var err error
		if root, err = filepath.EvalSymlinks(root); err != nil {
			t.Fatal(err)
		}
	}
	a := New("win11-dev", "test", filepath.Join(root, "exec"))
	a.Root = root
	if runtime.GOOS != "windows" {
		if err := os.MkdirAll(filepath.Join(root, "c"), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	if tune != nil {
		tune(a)
	}
	if err := a.Start(); err != nil {
		t.Fatal(err)
	}
	x, y := net.Pipe()
	go func() { _ = a.Serve(y) }()
	h := &harness{t: t, a: a, c: mux.New(x, mux.Opener), root: root}
	t.Cleanup(func() {
		x.Close()
		y.Close()
		h.endCommands()
		a.Close()
	})
	if m := h.control(); m.Hello == nil || m.Hello.Proto != wire.Proto || m.Hello.Profile != "win11-dev" {
		t.Fatalf("the first message is %+v, not the agent's hello", m)
	}
	return h
}

// endCommands kills what a test left running and waits for every command to end, so its files can go.
func (h *harness) endCommands() {
	h.a.mu.Lock()
	cmds := make([]*command, 0, len(h.a.commands))
	for _, c := range h.a.commands {
		cmds = append(cmds, c)
	}
	h.a.mu.Unlock()
	for _, c := range cmds {
		h.a.kill(c, "TEST_END")
		deadline := time.Now().Add(15 * time.Second)
		for {
			c.mu.Lock()
			ended := c.end != nil
			c.mu.Unlock()
			if ended || time.Now().After(deadline) {
				break
			}
			time.Sleep(20 * time.Millisecond)
		}
	}
}

func (h *harness) control() wire.Agent {
	h.t.Helper()
	select {
	case b := <-h.c.ControlMessages():
		var m wire.Agent
		if err := json.Unmarshal(b, &m); err != nil {
			h.t.Fatalf("stream 0 sent %q: %v", b, err)
		}
		return m
	case <-time.After(20 * time.Second):
		h.t.Fatal("stream 0 sent nothing")
	}
	return wire.Agent{}
}

// ask sends one call on stream 0 and returns its reply.
func (h *harness) ask(m wire.Agent) wire.Agent {
	h.t.Helper()
	h.call++
	m.Call = h.call
	if err := h.c.SendControl(m); err != nil {
		h.t.Fatal(err)
	}
	for {
		r := h.control()
		if r.Reply == m.Call {
			return r
		}
	}
}

// path is a drive-absolute path the test may use, and where it is on this machine.
func (h *harness) path(rel string) (wirePath, local string) {
	if runtime.GOOS == "windows" {
		p := filepath.Join(h.root, filepath.FromSlash(rel))
		return p, p
	}
	return `C:\` + strings.ReplaceAll(rel, "/", `\`), filepath.Join(h.root, "c", filepath.FromSlash(rel))
}

func helperRun(mode string, extraEnv ...string) wire.Request {
	return wire.Request{Op: "run", Argv: []string{os.Args[0]}, Env: append([]string{helperEnv + "=" + mode}, extraEnv...)}
}

type record struct {
	kind byte
	data []byte
}

type result struct {
	started *wire.Started
	records []record
	offset  int64
	exit    *wire.Ended
	err     string
	kill    *wire.Killed
	status  json.RawMessage
	closed  bool
}

func (r *result) text(kind byte) string {
	var b strings.Builder
	for _, rec := range r.records {
		if rec.kind == kind {
			b.Write(rec.data)
		}
	}
	return b.String()
}

func (h *harness) open(req wire.Request) *mux.Stream {
	h.t.Helper()
	s, err := h.c.Open(req)
	if err != nil {
		h.t.Fatal(err)
	}
	return s
}

// collect reads s until its final message, or until stop says the test has what it waits for.
func (h *harness) collect(s *mux.Stream, r *result, stop func(*result) bool) *result {
	h.t.Helper()
	if r == nil {
		r = &result{}
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	for {
		if stop != nil && stop(r) {
			return r
		}
		ev, err := s.Recv(ctx)
		if errors.Is(err, io.EOF) {
			return r
		}
		if err != nil {
			h.t.Fatalf("stream %d: %v (so far: %+v)", s.ID(), err, r)
		}
		if ev.Kind != wire.KindControl {
			r.records = append(r.records, record{ev.Kind, ev.Data})
			r.offset += wire.RecordHeader + int64(len(ev.Data))
			continue
		}
		m := ev.Control
		switch {
		case m.Started != nil:
			r.started = m.Started
			r.offset = m.Started.Offset
		case m.Exit != nil:
			r.exit = m.Exit
		case m.Error != "":
			r.err = m.Error
		case m.Kill != nil:
			r.kill = m.Kill
		case len(m.Status) > 0:
			r.status = m.Status
		case m.Closed:
			r.closed = true
		}
	}
}

func (h *harness) do(req wire.Request) *result {
	h.t.Helper()
	return h.collect(h.open(req), nil, nil)
}

func exitCode(e *wire.Ended) int {
	if e == nil || e.Code == nil {
		return -1
	}
	return *e.Code
}

func TestStreamZero(t *testing.T) {
	var setTo time.Time
	h := newHarness(t, func(a *Agent) {
		a.SetTime = func(t time.Time) error { setTo = t; return nil }
		a.PostRestore = func(context.Context) string { return "renewed" }
		a.Network = func(_ context.Context, nc wire.NetworkCheck) wire.Check {
			return wire.Check{OK: true, Detail: strings.Join(nc.Blocked, ",")}
		}
	})
	if err := h.c.SendControl(wire.Agent{Hello: &wire.Hello{Proto: wire.Proto, Session: "s1"}}); err != nil {
		t.Fatal(err)
	}
	if m := h.control(); m.Hello == nil || m.Hello.AgentVersion != "test" || m.Hello.Session != "s1" {
		t.Fatalf("a hello got %+v", m)
	}
	if err := h.c.SendControl(wire.Agent{Ping: &wire.Ping{Seq: 41}}); err != nil {
		t.Fatal(err)
	}
	m := h.control()
	if m.Pong == nil || m.Pong.Seq != 41 {
		t.Fatalf("a ping got %+v", m)
	}
	if _, err := time.Parse(time.RFC3339Nano, m.Pong.UTC); err != nil {
		t.Fatalf("pong time %q: %v", m.Pong.UTC, err)
	}

	want := time.Date(2026, 12, 9, 1, 2, 3, 0, time.UTC)
	if r := h.ask(wire.Agent{SetTime: &wire.SetTime{UTC: want.Format(time.RFC3339Nano)}}); r.SetTime == nil || r.Error != "" {
		t.Fatalf("set-time got %+v", r)
	}
	if !setTo.Equal(want) {
		t.Fatalf("the clock was set to %v, want %v", setTo, want)
	}
	if r := h.ask(wire.Agent{SetTime: &wire.SetTime{UTC: "yesterday"}}); r.Error == "" {
		t.Fatalf("set-time to a bad time got %+v", r)
	}
	if r := h.ask(wire.Agent{PostRestore: &wire.PostRestore{}}); r.PostRestore == nil || r.PostRestore.Detail != "renewed" {
		t.Fatalf("post-restore got %+v", r)
	}
	r := h.ask(wire.Agent{Check: &wire.Check{Name: wire.CheckNetwork, Network: &wire.NetworkCheck{Blocked: []string{"10.0.2.2:22"}}}})
	if r.Check == nil || !r.Check.OK || r.Check.Name != wire.CheckNetwork || r.Check.Detail != "10.0.2.2:22" {
		t.Fatalf("a network check got %+v", r)
	}
	if r := h.ask(wire.Agent{Check: &wire.Check{Name: wire.CheckNetwork}}); r.Error == "" {
		t.Fatalf("a network check without targets got %+v", r)
	}
	if r := h.ask(wire.Agent{Check: &wire.Check{Name: "kernel"}}); r.Error == "" {
		t.Fatalf("an unknown check got %+v", r)
	}
	if r := h.ask(wire.Agent{Df: &wire.Df{}}); r.Df == nil || r.Df.Path != `C:\` || r.Df.TotalBytes == 0 || r.Df.FreeBytes == 0 {
		t.Fatalf("df got %+v", r)
	}
	if r := h.ask(wire.Agent{Df: &wire.Df{Path: `C:\..\x`}}); r.Error == "" {
		t.Fatalf("df of a bad path got %+v", r)
	}
}

func TestRunRecordsAndExit(t *testing.T) {
	h := newHarness(t, nil)
	r := h.do(helperRun("print"))
	if r.err != "" || r.started == nil || !wire.ValidID(r.started.ID) || r.started.Offset != 0 {
		t.Fatalf("run got %+v", r)
	}
	if got := r.text(wire.KindStdout); got != "out\n" {
		t.Fatalf("stdout %q", got)
	}
	if got := r.text(wire.KindStderr); got != "err\n" {
		t.Fatalf("stderr %q", got)
	}
	if exitCode(r.exit) != 3 || r.exit.Killed != "" || r.exit.Offset != r.offset {
		t.Fatalf("exit %+v at offset %d", r.exit, r.offset)
	}
	// The output stays: an attach from 0 replays it, and its file holds the same records.
	again := h.do(wire.Request{Op: "attach", ID: r.started.ID})
	if again.text(wire.KindStdout) != "out\n" || exitCode(again.exit) != 3 {
		t.Fatalf("attach after the end got %+v", again)
	}
	b, err := os.ReadFile(filepath.Join(h.a.ExecRoot, r.started.ID, "output"))
	if err != nil || int64(len(b)) != r.offset {
		t.Fatalf("the output file has %d bytes (%v), want %d", len(b), err, r.offset)
	}
	var st struct {
		Commands []CommandStatus `json:"commands"`
	}
	sr := h.do(wire.Request{Op: "status"})
	if err := json.Unmarshal(sr.status, &st); err != nil || len(st.Commands) != 1 || st.Commands[0].State != "ended" {
		t.Fatalf("status %s (%v)", sr.status, err)
	}
}

func TestArgvQuoting(t *testing.T) {
	h := newHarness(t, nil)
	args := []string{"a b", `c"d`, `e\`, `f\\"g`, "", "ü"}
	req := helperRun("args")
	req.Argv = append(req.Argv, args...)
	r := h.do(req)
	var got []string
	if err := json.Unmarshal([]byte(strings.TrimSpace(r.text(wire.KindStdout))), &got); err != nil {
		t.Fatalf("output %q: %v", r.text(wire.KindStdout), err)
	}
	if fmt.Sprint(got) != fmt.Sprint(args) || len(got) != len(args) {
		t.Fatalf("the command saw %q, want %q", got, args)
	}
}

func TestReattachByOffset(t *testing.T) {
	h := newHarness(t, nil)
	_, gate := h.path("gate")
	s := h.open(helperRun("gate", gateEnv+"="+gate))
	r := h.collect(s, nil, func(r *result) bool { return strings.Contains(r.text(wire.KindStdout), "first\n") })
	id, off := r.started.ID, r.offset
	if off != wire.RecordHeader+int64(len("first\n")) {
		t.Fatalf("after the first record the offset is %d", off)
	}
	s.Close() // the call goes; the command stays
	if r := h.collect(s, nil, nil); r.exit != nil {
		t.Fatalf("a closed call got %+v", r)
	}

	if r := h.do(wire.Request{Op: "attach", ID: id, Offset: 3}); !strings.Contains(r.err, "not the start of a record") {
		t.Fatalf("an attach inside a record got %+v", r)
	}
	if r := h.do(wire.Request{Op: "attach", ID: "0123456789abcdef"}); !strings.Contains(r.err, "no command") {
		t.Fatalf("an attach to an unknown command got %+v", r)
	}
	if r := h.do(wire.Request{Op: "attach", ID: "../../x"}); !strings.Contains(r.err, "no command") {
		t.Fatalf("an attach to a bad ID got %+v", r)
	}

	if err := os.WriteFile(gate, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	rest := h.do(wire.Request{Op: "attach", ID: id, Offset: off})
	if rest.started == nil || rest.started.Offset != off || rest.text(wire.KindStdout) != "second\n" || exitCode(rest.exit) != 0 {
		t.Fatalf("the reattach got %+v", rest)
	}
	if rest.exit.Offset != rest.offset {
		t.Fatalf("exit offset %d, the records end at %d", rest.exit.Offset, rest.offset)
	}
}

func TestStdinAndItsEnd(t *testing.T) {
	h := newHarness(t, nil)
	s := h.open(helperRun("echo"))
	ctx := context.Background()
	if err := s.Write(ctx, wire.KindStdin, []byte("hello\n")); err != nil {
		t.Fatal(err)
	}
	if err := s.Write(ctx, wire.KindStdin, nil); err != nil {
		t.Fatal(err)
	}
	r := h.collect(s, nil, nil)
	if got := r.text(wire.KindStdout); got != "hello\nstdin ended\n" || exitCode(r.exit) != 0 {
		t.Fatalf("stdout %q, exit %+v", got, r.exit)
	}
}

func TestKillEndsTheWholeTree(t *testing.T) {
	t.Run("in its group", func(t *testing.T) { testKill(t, "tree") })
	t.Run("a child that left the group", func(t *testing.T) { testKill(t, "tree-detached") })
}

func testKill(t *testing.T, mode string) {
	h := newHarness(t, nil)
	s := h.open(helperRun(mode))
	r := h.collect(s, nil, func(r *result) bool { return strings.HasSuffix(r.text(wire.KindStdout), "\n") })
	var child int
	if _, err := fmt.Sscanf(r.text(wire.KindStdout), "child %d", &child); err != nil {
		t.Fatalf("stdout %q: %v", r.text(wire.KindStdout), err)
	}
	k := h.do(wire.Request{Op: "kill", ID: r.started.ID})
	if k.kill == nil || k.kill.Processes < 2 || k.kill.Left != 0 {
		t.Fatalf("kill got %+v", k)
	}
	r = h.collect(s, r, nil)
	if r.exit == nil || r.exit.Killed != wire.KilledByCtl {
		t.Fatalf("the killed command ended %+v", r.exit)
	}
	if runtime.GOOS == "windows" && exitCode(r.exit) != 137 {
		t.Fatalf("the killed command's code is %d", exitCode(r.exit))
	}
	deadline := time.Now().Add(10 * time.Second)
	for !processGone(child) {
		if time.Now().After(deadline) {
			t.Fatalf("the command's child %d is still running", child)
		}
		time.Sleep(50 * time.Millisecond)
	}
	if k := h.do(wire.Request{Op: "kill", ID: r.started.ID}); k.kill == nil || k.kill.Processes != 0 {
		t.Fatalf("a second kill got %+v", k)
	}
}

func TestUnattachedCommandIsKilled(t *testing.T) {
	h := newHarness(t, func(a *Agent) {
		a.UnattachedLimit = 300 * time.Millisecond
		a.SweepEvery = 50 * time.Millisecond
	})
	s := h.open(helperRun("sleep"))
	r := h.collect(s, nil, func(r *result) bool { return r.started != nil })
	s.Close()
	h.collect(s, nil, nil)
	deadline := time.Now().Add(15 * time.Second)
	for {
		h.a.mu.Lock()
		c := h.a.commands[r.started.ID]
		h.a.mu.Unlock()
		c.mu.Lock()
		end := c.end
		c.mu.Unlock()
		if end != nil {
			if end.Killed != wire.KilledUnattached {
				t.Fatalf("the command ended %+v", end)
			}
			return
		}
		if time.Now().After(deadline) {
			t.Fatal("the unattached command still runs")
		}
		time.Sleep(50 * time.Millisecond)
	}
}

func TestRetentionRemovesEndedCommands(t *testing.T) {
	h := newHarness(t, func(a *Agent) {
		a.Retention = 100 * time.Millisecond
		a.SweepEvery = 50 * time.Millisecond
	})
	r := h.do(helperRun("print"))
	dir := filepath.Join(h.a.ExecRoot, r.started.ID)
	deadline := time.Now().Add(10 * time.Second)
	for {
		if _, err := os.Stat(dir); errors.Is(err, os.ErrNotExist) && h.a.lookup(r.started.ID) == nil {
			return
		}
		if time.Now().After(deadline) {
			t.Fatal("the ended command's files are still kept")
		}
		time.Sleep(50 * time.Millisecond)
	}
}

func TestOutputCap(t *testing.T) {
	h := newHarness(t, func(a *Agent) { a.OutputCap = 64 << 10 })
	r := h.do(helperRun("big", bytesEnv+"=300000"))
	if exitCode(r.exit) != 0 || r.exit.Dropped == 0 {
		t.Fatalf("exit %+v", r.exit)
	}
	if !strings.Contains(r.text(wire.KindStderr), "; the rest is not kept") {
		t.Fatalf("stderr %q", r.text(wire.KindStderr))
	}
	if r.offset > 64<<10 {
		t.Fatalf("%d bytes of output were kept over a cap of %d", r.offset, 64<<10)
	}
	if kept := int64(len(r.text(wire.KindStdout))); kept+r.exit.Dropped != 300000 {
		t.Fatalf("kept %d and dropped %d of 300000 bytes", kept, r.exit.Dropped)
	}
}

func TestTerminal(t *testing.T) {
	h := newHarness(t, nil)
	req := helperRun("tty")
	req.Tty, req.Rows, req.Cols = true, 30, 100
	s := h.open(req)
	if err := s.Send(wire.Control{Resize: &wire.Size{Rows: 40, Cols: 120}}); err != nil {
		t.Fatal(err)
	}
	r := h.collect(s, nil, nil)
	if !strings.Contains(r.text(wire.KindStdout), "tty:true") || exitCode(r.exit) != 0 {
		t.Fatalf("stdout %q, exit %+v", r.text(wire.KindStdout), r.exit)
	}
}

func TestBadRequests(t *testing.T) {
	h := newHarness(t, nil)
	for _, req := range []wire.Request{
		{Op: "run", Argv: []string{os.Args[0]}, Cwd: `relative\dir`},
		{Op: "run", Argv: []string{os.Args[0]}, Cwd: `C:\work\..\..`},
		{Op: "run", Argv: []string{os.Args[0]}, Env: []string{"NOEQUALS"}},
		{Op: "run", Argv: []string{"orbit-no-such-program"}},
		{Op: "tar-in", Path: `\\host\share`},
		{Op: "tar-out", Path: `C:\work\CON`},
		{Op: "tar-out", Path: `C:\work\file.txt:stream`},
		{Op: "kill", ID: "nope"},
		{Op: "mount"},
	} {
		if r := h.do(req); r.err == "" || r.exit != nil {
			t.Errorf("%+v got %+v", req, r)
		}
	}
}

// buildTar is an archive of the given entries; a name ending in / is a directory, "->" makes a symbolic link and
// "=>" a hard link.
func buildTar(t *testing.T, entries ...string) []byte {
	t.Helper()
	var b bytes.Buffer
	tw := tar.NewWriter(&b)
	for _, e := range entries {
		var hdr *tar.Header
		switch {
		case strings.Contains(e, "->"):
			name, target, _ := strings.Cut(e, "->")
			hdr = &tar.Header{Name: name, Typeflag: tar.TypeSymlink, Linkname: target, Mode: 0o777}
		case strings.Contains(e, "=>"):
			name, target, _ := strings.Cut(e, "=>")
			hdr = &tar.Header{Name: name, Typeflag: tar.TypeLink, Linkname: target, Mode: 0o644}
		case strings.HasSuffix(e, "/"):
			hdr = &tar.Header{Name: e, Typeflag: tar.TypeDir, Mode: 0o755}
		default:
			hdr = &tar.Header{Name: e, Typeflag: tar.TypeReg, Mode: 0o644, Size: int64(len("content of " + e))}
		}
		hdr.ModTime = time.Date(2026, 1, 2, 3, 4, 5, 0, time.UTC)
		if err := tw.WriteHeader(hdr); err != nil {
			t.Fatal(err)
		}
		if hdr.Typeflag == tar.TypeReg {
			_, _ = tw.Write([]byte("content of " + e))
		}
	}
	if err := tw.Close(); err != nil {
		t.Fatal(err)
	}
	return b.Bytes()
}

// tarIn sends archive to a tar-in of path. The agent may end the call before it has read everything, when it
// refuses an entry, as it may in front of PID 1.
func (h *harness) tarIn(path string, archive []byte) *result {
	h.t.Helper()
	s := h.open(wire.Request{Op: "tar-in", Path: path})
	ctx := context.Background()
	err := s.Write(ctx, wire.KindStdin, archive)
	if err == nil {
		err = s.Write(ctx, wire.KindStdin, nil)
	}
	if err != nil && !errors.Is(err, mux.ErrClosed) {
		h.t.Fatal(err)
	}
	return h.collect(s, nil, nil)
}

// in is the harness for subtest t.
func (h *harness) in(t *testing.T) *harness {
	c := *h
	c.t = t
	return &c
}

func TestTarOutAndIn(t *testing.T) {
	h := newHarness(t, nil)
	srcWire, src := h.path("src")
	big := bytes.Repeat([]byte("0123456789abcdef"), 64<<10) // 1 MiB: many frames and credit grants
	for name, data := range map[string][]byte{"a.txt": []byte("alpha"), "sub/b.bin": big, "empty/": nil} {
		p := filepath.Join(src, filepath.FromSlash(name))
		if strings.HasSuffix(name, "/") {
			if err := os.MkdirAll(p, 0o755); err != nil {
				t.Fatal(err)
			}
			continue
		}
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, data, 0o644); err != nil {
			t.Fatal(err)
		}
	}
	out := h.do(wire.Request{Op: "tar-out", Path: srcWire})
	if exitCode(out.exit) != 0 || out.text(wire.KindStderr) != "" {
		t.Fatalf("tar-out: exit %+v, stderr %q", out.exit, out.text(wire.KindStderr))
	}
	archive := []byte(out.text(wire.KindStdout))
	var names []string
	tr := tar.NewReader(bytes.NewReader(archive))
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
	if want := "[src/ src/a.txt src/empty/ src/sub/ src/sub/b.bin]"; fmt.Sprint(names) != want {
		t.Fatalf("tar-out wrote %v, want %s", names, want)
	}

	dstWire, dst := h.path("dst")
	in := h.tarIn(dstWire, archive)
	if exitCode(in.exit) != 0 {
		t.Fatalf("tar-in: exit %+v, stderr %q", in.exit, in.text(wire.KindStderr))
	}
	if b, err := os.ReadFile(filepath.Join(dst, "src", "sub", "b.bin")); err != nil || !bytes.Equal(b, big) {
		t.Fatalf("the copied file has %d bytes (%v)", len(b), err)
	}
	if b, _ := os.ReadFile(filepath.Join(dst, "src", "a.txt")); string(b) != "alpha" {
		t.Fatalf("a.txt is %q", b)
	}
	if fi, err := os.Stat(filepath.Join(dst, "src", "empty")); err != nil || !fi.IsDir() {
		t.Fatalf("the empty directory: %v", err)
	}
	// A second copy over the first replaces its files.
	if in := h.tarIn(dstWire, archive); exitCode(in.exit) != 0 {
		t.Fatalf("a second tar-in: exit %+v, stderr %q", in.exit, in.text(wire.KindStderr))
	}
}

func TestTarInRefusals(t *testing.T) {
	h := newHarness(t, nil)
	_, outside := h.path("outside")
	if err := os.MkdirAll(outside, 0o755); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		name    string
		entries []string
	}{
		{"parent", []string{"../escaped.txt"}},
		{"deep parent", []string{"a/../../escaped.txt"}},
		{"absolute", []string{"/escaped.txt"}},
		{"drive", []string{"C:/escaped.txt"}},
		{"device", []string{"CON"}},
		{"device with extension", []string{"a/NUL.txt"}},
		{"stream", []string{"file.txt:stream"}},
		{"hard link out", []string{"a=>../outside/x"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			h := h.in(t)
			dstWire, dst := h.path("dst-" + strings.ReplaceAll(tc.name, " ", "-"))
			r := h.tarIn(dstWire, buildTar(t, tc.entries...))
			if exitCode(r.exit) != 1 || !strings.Contains(r.text(wire.KindStderr), "refused") {
				t.Fatalf("exit %+v, stderr %q", r.exit, r.text(wire.KindStderr))
			}
			for _, p := range []string{filepath.Join(filepath.Dir(dst), "escaped.txt"), filepath.Join(h.root, "escaped.txt")} {
				if _, err := os.Lstat(p); err == nil {
					t.Fatalf("%s was written", p)
				}
			}
		})
	}

	t.Run("symbolic link entry", func(t *testing.T) {
		h := h.in(t)
		dstWire, dst := h.path("dst-symlink")
		r := h.tarIn(dstWire, buildTar(t, "link->../outside", "ok.txt"))
		if exitCode(r.exit) != 0 || !strings.Contains(r.text(wire.KindStderr), "link: skipped") {
			t.Fatalf("exit %+v, stderr %q", r.exit, r.text(wire.KindStderr))
		}
		if _, err := os.Lstat(filepath.Join(dst, "link")); err == nil {
			t.Fatal("the link was made")
		}
		if _, err := os.Stat(filepath.Join(dst, "ok.txt")); err != nil {
			t.Fatal(err)
		}
	})

	t.Run("destination through a reparse point", func(t *testing.T) {
		h := h.in(t)
		viaWire, via := h.path("via")
		makeReparsePoint(t, via, outside)
		r := h.tarIn(viaWire+`\sub`, buildTar(t, "x.txt"))
		if exitCode(r.exit) != 1 || !strings.Contains(r.text(wire.KindStderr), "reparse point") {
			t.Fatalf("exit %+v, stderr %q", r.exit, r.text(wire.KindStderr))
		}
		if _, err := os.Lstat(filepath.Join(outside, "sub")); err == nil {
			t.Fatal("the copy wrote through the reparse point")
		}
	})

	t.Run("entry through a reparse point", func(t *testing.T) {
		h := h.in(t)
		dstWire, dst := h.path("dst-inner")
		if err := os.MkdirAll(dst, 0o755); err != nil {
			t.Fatal(err)
		}
		makeReparsePoint(t, filepath.Join(dst, "inner"), outside)
		r := h.tarIn(dstWire, buildTar(t, "inner/x.txt"))
		if exitCode(r.exit) != 1 || !strings.Contains(r.text(wire.KindStderr), "reparse point") {
			t.Fatalf("exit %+v, stderr %q", r.exit, r.text(wire.KindStderr))
		}
		if _, err := os.Lstat(filepath.Join(outside, "x.txt")); err == nil {
			t.Fatal("the copy wrote through the reparse point")
		}
	})
}

func TestTarOutSkipsReparsePoints(t *testing.T) {
	h := newHarness(t, nil)
	_, outside := h.path("outside")
	if err := os.MkdirAll(outside, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(outside, "secret.txt"), []byte("s"), 0o644); err != nil {
		t.Fatal(err)
	}
	srcWire, src := h.path("src")
	if err := os.MkdirAll(src, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(src, "z.txt"), []byte("z"), 0o644); err != nil {
		t.Fatal(err)
	}
	makeReparsePoint(t, filepath.Join(src, "link"), outside)
	r := h.do(wire.Request{Op: "tar-out", Path: srcWire})
	if exitCode(r.exit) != 0 || !strings.Contains(r.text(wire.KindStderr), "skipped: a reparse point") {
		t.Fatalf("exit %+v, stderr %q", r.exit, r.text(wire.KindStderr))
	}
	if strings.Contains(r.text(wire.KindStdout), "secret") {
		t.Fatal("the archive went through the reparse point")
	}
	if !strings.Contains(r.text(wire.KindStdout), "src/z.txt") {
		t.Fatal("the reparse point's siblings are missing")
	}
	// A reparse point as the source itself is refused.
	linkWire := srcWire + `\link`
	if r := h.do(wire.Request{Op: "tar-out", Path: linkWire}); exitCode(r.exit) != 1 {
		t.Fatalf("tar-out of a reparse point: exit %+v", r.exit)
	}
}

func TestMergeEnv(t *testing.T) {
	got, err := mergeEnv([]string{"Path=a", "HOME=h"}, []string{"PATH=b", "NEW=1"})
	if err != nil {
		t.Fatal(err)
	}
	want := "[Path=a HOME=h PATH=b NEW=1]"
	if runtime.GOOS == "windows" {
		want = "[PATH=b HOME=h NEW=1]"
	}
	if fmt.Sprint(got) != want {
		t.Fatalf("got %v, want %s", got, want)
	}
	for _, bad := range []string{"NOEQUALS", "=x", "A=\x00"} {
		if _, err := mergeEnv(nil, []string{bad}); err == nil {
			t.Errorf("%q was accepted", bad)
		}
	}
}
