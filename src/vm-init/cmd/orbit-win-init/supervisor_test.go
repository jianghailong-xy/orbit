//go:build linux

package main

import (
	"archive/tar"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"net/netip"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"

	"orbit/vm-init/internal/agentlink"
	"orbit/vm-init/internal/ctl"
	"orbit/vm-init/internal/probe"
	"orbit/vm-init/internal/wire"
)

var (
	setupOnce sync.Once
	shared    *reaper
)

// setup links the fakes once and shares one reaper: two reapers would take each other's children.
func setup(t *testing.T) *reaper {
	setupOnce.Do(func() {
		dir, err := os.MkdirTemp("", "orbit-win-init-fakes-")
		if err != nil {
			panic(err)
		}
		self, err := os.Executable()
		if err != nil {
			panic(err)
		}
		for _, name := range []string{"qemu-system-x86_64", "qemu-img", "passt", "swtpm"} {
			if err := os.Symlink(self, filepath.Join(dir, name)); err != nil {
				panic(err)
			}
		}
		qemuBin, qemuImgBin = filepath.Join(dir, "qemu-system-x86_64"), filepath.Join(dir, "qemu-img")
		passtBin, swtpmBin = filepath.Join(dir, "passt"), filepath.Join(dir, "swtpm")
		agentlink.HeartbeatEvery = 200 * time.Millisecond
		shared = newReaper()
	})
	return shared
}

type syncBuffer struct {
	mu sync.Mutex
	b  bytes.Buffer
}

func (b *syncBuffer) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.b.Write(p)
}

func (b *syncBuffer) String() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.b.String()
}

type harness struct {
	t      *testing.T
	s      *supervisor
	p      paths
	cfg    fakeConfig
	out    *syncBuffer
	done   chan error
	cancel context.CancelFunc
}

const bakedFree = 40 << 30

// start runs a supervisor against the fakes, with cfg's guest. tweak may change the supervisor before it starts.
func start(t *testing.T, cfg fakeConfig, tweak func(*supervisor)) *harness {
	r := setup(t)
	dir := t.TempDir()
	p := paths{base: filepath.Join(dir, "base"), scratch: filepath.Join(dir, "scratch")}
	for _, d := range []string{p.baseTPM(), p.scratch, filepath.Join(dir, "guest", "c", "work")} {
		if err := os.MkdirAll(d, 0o700); err != nil {
			t.Fatal(err)
		}
	}
	for _, f := range []string{p.baseDisk(), p.baseState(), p.baseVars(), filepath.Join(p.baseTPM(), "tpm2-00.permall")} {
		if err := os.WriteFile(f, []byte("x"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	if cfg.Profile == "" {
		cfg.Profile, cfg.SecureBootOK = "win11-dev", true
	}
	if cfg.EvalDays == 0 {
		cfg.EvalDays = 90
	}
	if cfg.FreeBytes == 0 {
		cfg.FreeBytes = bakedFree - 100<<20
	}
	cfg.Root = filepath.Join(dir, "guest")
	b, _ := json.Marshal(cfg)
	if err := os.WriteFile(filepath.Join(p.scratch, "fake.json"), b, 0o600); err != nil {
		t.Fatal(err)
	}
	img := image{Profile: cfg.Profile, Machine: "pc-q35-10.0", CPU: "Skylake-Client-v4", CPUs: 4, MemoryMiB: 6144, BakedFreeBytes: bakedFree}
	set := settings{bootLimit: 10 * time.Second, network: probe.Network{
		Targets:   []netip.AddrPort{netip.MustParseAddrPort("10.66.0.3:6443")},
		DNS:       netip.MustParseAddrPort("10.43.0.10:53"),
		Resolvers: []netip.Addr{netip.MustParseAddr("1.1.1.1")},
	}}
	ctx, cancel := context.WithCancel(context.Background())
	h := &harness{t: t, p: p, cfg: cfg, out: &syncBuffer{}, done: make(chan error, 1), cancel: cancel}
	h.s = newSupervisor(ctx, p, img, profiles[cfg.Profile], set, r, log.New(io.Discard, "", 0), h.out)
	h.s.outer = func(context.Context) error { return nil }
	h.s.census = func() ([]string, error) { return nil, nil }
	h.s.kvm = os.DevNull
	if tweak != nil {
		tweak(h.s)
	}
	if err := os.MkdirAll(p.run(), 0o700); err != nil {
		t.Fatal(err)
	}
	l, err := listenControl(p)
	if err != nil {
		t.Fatal(err)
	}
	go h.s.serveControl(l)
	go func() {
		err := h.s.run(ctx, false)
		h.s.shutdown()
		h.done <- err
	}()
	t.Cleanup(func() {
		cancel()
		select {
		case <-h.done:
		case <-time.After(30 * time.Second):
			t.Error("the supervisor did not stop")
		}
		l.Close()
	})
	return h
}

func (h *harness) ready() {
	h.t.Helper()
	deadline := time.Now().Add(20 * time.Second)
	for !h.s.status().Ready {
		select {
		case err := <-h.done:
			h.t.Fatalf("the supervisor ended before ready: %v", err)
		default:
		}
		if time.Now().After(deadline) {
			h.t.Fatalf("not ready: %+v", h.s.status())
		}
		time.Sleep(20 * time.Millisecond)
	}
}

// ends waits for the supervisor to end with reason.
func (h *harness) ends(reason string) *failure {
	h.t.Helper()
	select {
	case err := <-h.done:
		h.done <- err // for the cleanup
		f := failureOf(err)
		if err == nil || f.Reason != reason {
			h.t.Fatalf("the supervisor ended with %v, want %s", err, reason)
		}
		if st := h.s.status(); st.Phase != "failed" || st.Reason == nil || *st.Reason != reason {
			h.t.Fatalf("status %+v after %s", st, reason)
		}
		return f
	case <-time.After(30 * time.Second):
		h.t.Fatalf("the supervisor did not end with %s; status %+v", reason, h.s.status())
		return nil
	}
}

func (h *harness) qemu() *child {
	h.s.mu.Lock()
	defer h.s.mu.Unlock()
	return h.s.m.qemu
}

// ctl runs one verb in process. A run or attach client keeps its stdin open after what it sends, as the apiserver's
// relay does: its stream ending means the client left.
func (h *harness) ctl(stdin io.Reader, args ...string) (code int, stdout, stderr string) {
	var out, errw bytes.Buffer
	if stdin == nil {
		stdin = strings.NewReader("")
	}
	if args[0] == "run" || args[0] == "attach" {
		stdin = &blockingAfter{r: stdin}
	}
	code = ctl.Windows(h.p.control()).Main(args, stdin, &out, &errw)
	return code, out.String(), errw.String()
}

type record struct {
	kind byte
	data []byte
	ctl  wire.Control
}

func records(t *testing.T, raw string) []record {
	t.Helper()
	var out []record
	r := strings.NewReader(raw)
	for {
		kind, p, err := wire.ReadRecord(r, wire.MaxClientFrame)
		if err == io.EOF {
			return out
		}
		if err != nil {
			t.Fatalf("records: %v", err)
		}
		rec := record{kind: kind, data: p}
		if kind == wire.KindControl {
			if err := json.Unmarshal(p, &rec.ctl); err != nil {
				t.Fatalf("a control record %q: %v", p, err)
			}
		}
		out = append(out, rec)
	}
}

func runRecord(t *testing.T, rr wire.RunRequest) []byte {
	b, _ := json.Marshal(rr)
	var buf bytes.Buffer
	if err := wire.WriteRecord(&buf, wire.KindControl, b); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func TestBootRelaysAndReset(t *testing.T) {
	h := start(t, fakeConfig{}, nil)
	h.ready()

	var pr proof
	if err := json.Unmarshal([]byte(strings.TrimSpace(h.out.String())), &pr); err != nil {
		t.Fatalf("the ready proof %q: %v", h.out.String(), err)
	}
	if pr.Event != "ready" || pr.Profile != "win11-dev" || pr.EvaluationDaysLeft != 90 || pr.FreeBytes != bakedFree-100<<20 ||
		pr.Network != "confined" || pr.PostRestore != "renewed" || pr.SkewAfterMs > 2000 || pr.SkewAfterMs < -2000 {
		t.Fatalf("proof %+v", pr)
	}
	hasSteps(t, pr, "outerProof", "scratch", "swtpm", "passt", "qemuStart", "restore", "agentHello", "clock",
		"postRestore", "network", "postRestoreAndNetwork", "secureBoot", "df", "evaluation", "checks", "listeners")
	for _, sock := range []string{h.p.control(), h.p.qmp(), h.p.agent(), h.p.passt()} {
		if fi, err := os.Stat(sock); err != nil || fi.Mode().Perm() != 0o600 {
			t.Fatalf("%s: %v %v, want a 0600 socket", sock, fi.Mode(), err)
		}
	}
	if fi, err := os.Stat(h.p.run()); err != nil || fi.Mode().Perm() != 0o700 {
		t.Fatalf("the run directory: %v %v", fi.Mode(), err)
	}

	t.Run("status", func(t *testing.T) {
		code, out, _ := h.ctl(nil, "status")
		var st statusView
		if code != 0 || json.Unmarshal([]byte(out), &st) != nil || st.Phase != "ready" || !st.Ready || st.Profile != "win11-dev" ||
			st.LastProbeAt == nil || st.EvaluationDaysLeft == nil || st.ResetID != nil || st.Reason != nil {
			t.Fatalf("status %d %q", code, out)
		}
	})

	t.Run("run", func(t *testing.T) {
		in := runRecord(t, wire.RunRequest{Argv: []string{"sh", "-c", "echo out; echo err >&2; exit 3"}})
		code, out, _ := h.ctl(bytes.NewReader(in), "run", "--frames")
		recs := records(t, out)
		if code != 3 || len(recs) < 3 || recs[0].ctl.Started == nil || recs[len(recs)-1].ctl.Exit == nil {
			t.Fatalf("run: %d %+v", code, recs)
		}
		var stdout, stderr string
		offset := int64(0)
		for _, r := range recs {
			switch r.kind {
			case wire.KindStdout:
				stdout += string(r.data)
			case wire.KindStderr:
				stderr += string(r.data)
			}
			if r.kind != wire.KindControl {
				offset += int64(wire.RecordHeader + len(r.data))
			}
		}
		end := recs[len(recs)-1].ctl.Exit
		if stdout != "out\n" || stderr != "err\n" || end.Code == nil || *end.Code != 3 || end.Offset != offset {
			t.Fatalf("stdout %q stderr %q end %+v (offset %d)", stdout, stderr, end, offset)
		}
	})

	t.Run("refusals", func(t *testing.T) {
		if code, out, _ := h.ctl(strings.NewReader("not a record"), "run", "--frames"); code != ctl.ExitRefused ||
			!strings.Contains(out, "request record") {
			t.Fatalf("a run without its request: %d %q", code, out)
		}
		in := runRecord(t, wire.RunRequest{Argv: []string{"sh"}, Cwd: `C:\..\x`})
		if code, out, _ := h.ctl(bytes.NewReader(in), "run", "--frames"); code != ctl.ExitRefused || !strings.Contains(out, "drive-absolute") {
			t.Fatalf("a bad cwd: %d %q", code, out)
		}
		for _, args := range [][]string{{"run"}, {"attach", "--frames", "0123456789abcdef"}, {"attach", "--frames", "XYZ", "0"},
			{"attach", "--frames", "0123456789abcdef", "-1"}, {"attach", "--frames", "0123456789abcdef", "+1"},
			{"kill", "0123456789abcde"}, {"tar-in", "work"}, {"tar-out", `\\host\share`}, {"reset", "abc"}, {"status", "x"}, {"shell"}} {
			if code, _, _ := h.ctl(nil, args...); code != 2 {
				t.Errorf("ctl %v: %d, want the usage", args, code)
			}
		}
	})

	var longID string
	var firstEnd int64
	t.Run("reattach by offset", func(t *testing.T) {
		in := runRecord(t, wire.RunRequest{Argv: []string{"sh", "-c", "echo first; read line; echo \"got $line\"; sleep 0.2; echo last"}})
		pr, pw := io.Pipe()
		var out syncBuffer
		codeCh := make(chan int, 1)
		go func() { codeCh <- ctl.Windows(h.p.control()).Main([]string{"run", "--frames"}, pr, &out, io.Discard) }()
		if _, err := pw.Write(in); err != nil {
			t.Fatal(err)
		}
		deadline := time.Now().Add(10 * time.Second)
		for !strings.Contains(out.String(), "first") {
			if time.Now().After(deadline) {
				t.Fatalf("no first line: %q", out.String())
			}
			time.Sleep(10 * time.Millisecond)
		}
		recs := records(t, out.String())
		longID = recs[0].ctl.Started.ID
		firstEnd = int64(wire.RecordHeader + len(recs[1].data))
		pw.Close() // the client goes; the command waits for its stdin
		if code := <-codeCh; code != ctl.ExitLost {
			t.Fatalf("a client that went: %d", code)
		}
		var stdin bytes.Buffer
		_ = wire.WriteRecord(&stdin, wire.KindStdin, []byte("hello\n"))
		code, out2, _ := h.ctl(&stdin, "attach", "--frames", longID, fmt.Sprint(firstEnd))
		recs = records(t, out2)
		var got string
		for _, r := range recs {
			if r.kind == wire.KindStdout {
				got += string(r.data)
			}
		}
		if code != 0 || recs[0].ctl.Started == nil || recs[0].ctl.Started.Offset != firstEnd || got != "got hello\nlast\n" {
			t.Fatalf("attach: %d %q %+v", code, got, recs)
		}
		// The whole output again from the start.
		code, out3, _ := h.ctl(nil, "attach", "--frames", longID, "0")
		if code != 0 || !strings.Contains(out3, "first") || !strings.Contains(out3, "last") {
			t.Fatalf("attach from 0: %d %q", code, out3)
		}
		if code, out4, _ := h.ctl(nil, "attach", "--frames", longID, "3"); code != ctl.ExitRefused || !strings.Contains(out4, "not the start of a record") {
			t.Fatalf("attach mid-record: %d %q", code, out4)
		}
	})

	t.Run("kill", func(t *testing.T) {
		pr, pw := io.Pipe()
		var out syncBuffer
		codeCh := make(chan int, 1)
		go func() { codeCh <- ctl.Windows(h.p.control()).Main([]string{"run", "--frames"}, pr, &out, io.Discard) }()
		_, _ = pw.Write(runRecord(t, wire.RunRequest{Argv: []string{"sleep", "30"}}))
		var id string
		deadline := time.Now().Add(10 * time.Second)
		for id == "" {
			if recs := records(t, out.String()); len(recs) > 0 && recs[0].ctl.Started != nil {
				id = recs[0].ctl.Started.ID
			}
			if time.Now().After(deadline) {
				t.Fatal("the command did not start")
			}
			time.Sleep(10 * time.Millisecond)
		}
		code, kout, _ := h.ctl(nil, "kill", id)
		var k wire.Killed
		if code != 0 || json.Unmarshal([]byte(kout), &k) != nil || k.Processes < 1 || k.Left != 0 {
			t.Fatalf("kill: %d %q", code, kout)
		}
		if code := <-codeCh; code != 137 {
			t.Fatalf("the killed command's client: %d", code)
		}
		recs := records(t, out.String())
		if end := recs[len(recs)-1].ctl.Exit; end == nil || end.Killed != wire.KilledByCtl {
			t.Fatalf("the killed command's end: %+v", recs[len(recs)-1])
		}
		pw.Close()
	})

	t.Run("copy both ways", func(t *testing.T) {
		var archive bytes.Buffer
		tw := tar.NewWriter(&archive)
		body := bytes.Repeat([]byte("orbit "), 100000)
		_ = tw.WriteHeader(&tar.Header{Name: "dir/a.txt", Mode: 0o644, Size: int64(len(body)), Typeflag: tar.TypeReg})
		_, _ = tw.Write(body)
		_ = tw.Close()
		if code, _, errs := h.ctl(&archive, "tar-in", `C:\work\in`); code != 0 {
			t.Fatalf("tar-in: %d %s", code, errs)
		}
		if b, err := os.ReadFile(filepath.Join(h.cfg.Root, "c", "work", "in", "dir", "a.txt")); err != nil || !bytes.Equal(b, body) {
			t.Fatalf("the copied file: %d bytes, %v", len(b), err)
		}
		code, out, errs := h.ctl(nil, "tar-out", "C:/work/in")
		if code != 0 {
			t.Fatalf("tar-out: %d %s", code, errs)
		}
		tr := tar.NewReader(strings.NewReader(out))
		var names []string
		for {
			hdr, err := tr.Next()
			if err != nil {
				break
			}
			names = append(names, hdr.Name)
			if hdr.Name == "in/dir/a.txt" {
				b, _ := io.ReadAll(tr)
				if !bytes.Equal(b, body) {
					t.Fatal("tar-out changed the file")
				}
			}
		}
		if strings.Join(names, " ") != "in/ in/dir/ in/dir/a.txt" {
			t.Fatalf("tar-out entries %v", names)
		}
		var evil bytes.Buffer
		tw = tar.NewWriter(&evil)
		_ = tw.WriteHeader(&tar.Header{Name: "../escape.txt", Mode: 0o644, Size: 1, Typeflag: tar.TypeReg})
		_, _ = tw.Write([]byte("x"))
		_ = tw.Close()
		if code, _, errs := h.ctl(&evil, "tar-in", `C:\work\in`); code != 1 || !strings.Contains(errs, "orbit-win-agent") {
			t.Fatalf("an archive that leaves its path: %d %q", code, errs)
		}
		if _, err := os.Stat(filepath.Join(h.cfg.Root, "c", "work", "escape.txt")); err == nil {
			t.Fatal("the archive escaped")
		}
	})

	t.Run("screenshot", func(t *testing.T) {
		code, out, errs := h.ctl(nil, "screenshot")
		if code != 0 || !strings.HasPrefix(out, "\x89PNG\r\n\x1a\n") {
			t.Fatalf("screenshot: %d %q %s", code, out[:min(len(out), 16)], errs)
		}
		if left, _ := filepath.Glob(filepath.Join(h.p.run(), "screen-*.png")); len(left) != 0 {
			t.Fatalf("screenshots left behind: %v", left)
		}
	})

	t.Run("reset", func(t *testing.T) {
		// A command running under the reset ends with SANDBOX_RESET.
		pr, pw := io.Pipe()
		defer pw.Close()
		var out syncBuffer
		codeCh := make(chan int, 1)
		go func() { codeCh <- ctl.Windows(h.p.control()).Main([]string{"run", "--frames"}, pr, &out, io.Discard) }()
		_, _ = pw.Write(runRecord(t, wire.RunRequest{Argv: []string{"sleep", "30"}}))
		deadline := time.Now().Add(10 * time.Second)
		for !strings.Contains(out.String(), "started") {
			if time.Now().After(deadline) {
				t.Fatal("the command did not start")
			}
			time.Sleep(10 * time.Millisecond)
		}
		before := h.qemu()
		const r1 = "0123456789abcdef0123456789abcdef"
		resetDone := make(chan int, 1)
		go func() {
			code, _, errs := h.ctl(nil, "reset", r1)
			if code != 0 {
				t.Errorf("reset: %d %s", code, errs)
			}
			resetDone <- code
		}()
		if code := <-codeCh; code != ctl.ExitLost {
			t.Fatalf("the fenced command's client: %d", code)
		}
		recs := records(t, out.String())
		if end := recs[len(recs)-1].ctl.Exit; end == nil || end.Killed != wire.KilledReset || end.Code != nil {
			t.Fatalf("the fenced command's end: %+v", recs[len(recs)-1])
		}
		// A different reset while this one runs is refused; the same one waits for its result.
		if code, _, errs := h.ctl(nil, "reset", strings.Repeat("e", 32)); code != ctl.ExitRefused || !strings.Contains(errs, "WINDOWS_RESET_IN_PROGRESS") {
			t.Fatalf("a concurrent reset: %d %q", code, errs)
		}
		if code, _, errs := h.ctl(nil, "reset", r1); code != 0 {
			t.Fatalf("the same reset again: %d %s", code, errs)
		}
		<-resetDone
		if h.qemu() == before || !h.s.status().Ready {
			t.Fatal("the reset did not replace the machine")
		}
		st := h.s.status()
		if st.ResetID == nil || *st.ResetID != r1 || st.Phase != "ready" {
			t.Fatalf("status after the reset: %+v", st)
		}
		if n := strings.Count(h.out.String(), `"event":"ready"`); n != 2 {
			t.Fatalf("%d ready proofs, want 2", n)
		}
		lines := strings.Split(strings.TrimSpace(h.out.String()), "\n")
		var again proof
		if err := json.Unmarshal([]byte(lines[len(lines)-1]), &again); err != nil || again.Generation != 1 {
			t.Fatalf("the reset's proof %q: %v", lines[len(lines)-1], err)
		}
		hasSteps(t, again, "fence", "stopOld", "scratch", "restore", "agentHello", "clock", "checks", "listeners")
		// The old machine's commands are gone, and say so.
		code, out2, _ := h.ctl(nil, "attach", "--frames", longID, fmt.Sprint(firstEnd))
		recs = records(t, out2)
		if code != ctl.ExitLost || len(recs) != 2 || recs[1].ctl.Exit == nil || recs[1].ctl.Exit.Killed != wire.KilledReset {
			t.Fatalf("attach across the reset: %d %+v", code, recs)
		}
		if code, kout, _ := h.ctl(nil, "kill", longID); code != 0 || !strings.Contains(kout, `"processes":0`) {
			t.Fatalf("kill across the reset: %d %q", code, kout)
		}
		// The new machine runs commands.
		code, out3, _ := h.ctl(bytes.NewReader(runRecord(t, wire.RunRequest{Argv: []string{"echo", "again"}})), "run", "--frames")
		if code != 0 || !strings.Contains(out3, "again") {
			t.Fatalf("a run after the reset: %d %q", code, out3)
		}
	})
}

// blockingAfter reads r, then blocks, as a client that keeps its stream open.
type blockingAfter struct{ r io.Reader }

func (b *blockingAfter) Read(p []byte) (int, error) {
	n, err := b.r.Read(p)
	if err == io.EOF {
		select {}
	}
	return n, err
}

// A call whose command, or copy, ends while its client still sends stdin gives its own exit code and exit record. The
// client's 4 MiB are far more than the sockets and the credit on the way hold.
func TestEndWhileTheClientStillSends(t *testing.T) {
	h := start(t, fakeConfig{}, nil)
	h.ready()
	const calls = 50
	var chunk bytes.Buffer
	_ = wire.WriteRecord(&chunk, wire.KindStdin, make([]byte, 32<<10))
	flood := bytes.Repeat(chunk.Bytes(), 128)
	// It ends once the first of its input has come.
	begin := runRecord(t, wire.RunRequest{Argv: []string{"sh", "-c", "head -c 1 >/dev/null; echo out; exit 7"}})
	check := func(t *testing.T, call func() (int, string)) {
		lost := 0
		for i := 0; i < calls; i++ {
			code, out := call()
			recs := records(t, out)
			var end *wire.Ended
			if len(recs) > 0 {
				end = recs[len(recs)-1].ctl.Exit
			}
			if code != 7 || end == nil || end.Code == nil || *end.Code != 7 {
				lost++
				if lost == 1 {
					t.Logf("the first one lost: %d %+v", code, recs)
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
			code, out, _ := h.ctl(io.MultiReader(bytes.NewReader(begin), bytes.NewReader(flood)), "run", "--frames")
			return code, out
		})
	})
	t.Run("attach", func(t *testing.T) {
		check(t, func() (int, string) {
			var first bytes.Buffer // of a client that goes once the command has started
			ctl.Windows(h.p.control()).Main([]string{"run", "--frames"}, bytes.NewReader(begin), &first, io.Discard)
			recs := records(t, first.String())
			if len(recs) == 0 || recs[0].ctl.Started == nil {
				t.Fatalf("the command did not start: %+v", recs)
			}
			code, out, _ := h.ctl(bytes.NewReader(flood), "attach", "--frames", recs[0].ctl.Started.ID, "0")
			return code, out
		})
	})
	t.Run("a refused tar-in", func(t *testing.T) {
		var evil bytes.Buffer
		tw := tar.NewWriter(&evil)
		_ = tw.WriteHeader(&tar.Header{Name: "../escape.txt", Mode: 0o644, Size: 4 << 20, Typeflag: tar.TypeReg})
		_, _ = tw.Write(make([]byte, 4<<20))
		_ = tw.Close()
		lost := 0
		for i := 0; i < calls; i++ {
			if code, _, errs := h.ctl(bytes.NewReader(evil.Bytes()), "tar-in", `C:\work\in`); code != 1 || !strings.Contains(errs, "is refused") {
				lost++
				if lost == 1 {
					t.Logf("the first one lost: %d %q", code, errs)
				}
			}
		}
		if lost > 0 {
			t.Errorf("%d of %d copies lost their end", lost, calls)
		}
	})
}

func TestFailureReasons(t *testing.T) {
	t.Run("QEMU_EXIT", func(t *testing.T) {
		h := start(t, fakeConfig{}, nil)
		h.ready()
		h.qemu().kill()
		h.ends("QEMU_EXIT")
	})
	t.Run("GUEST_PANIC", func(t *testing.T) {
		h := start(t, fakeConfig{}, nil)
		h.ready()
		_ = syscall.Kill(h.qemu().pid, syscall.SIGUSR1)
		if f := h.ends("GUEST_PANIC"); !strings.Contains(f.Message, "0xef") {
			t.Fatalf("message %q", f.Message)
		}
	})
	t.Run("AGENT_OFFLINE", func(t *testing.T) {
		h := start(t, fakeConfig{}, nil)
		h.ready()
		_ = syscall.Kill(h.qemu().pid, syscall.SIGUSR2)
		if f := h.ends("AGENT_OFFLINE"); !strings.Contains(f.Message, "heartbeats") {
			t.Fatalf("message %q", f.Message)
		}
	})
	t.Run("DISK_FULL", func(t *testing.T) {
		h := start(t, fakeConfig{}, func(s *supervisor) { s.diskLimit = 8 << 20 })
		h.ready()
		if err := os.WriteFile(filepath.Join(h.p.scratch, "fill"), make([]byte, 16<<20), 0o600); err != nil {
			t.Fatal(err)
		}
		h.ends("DISK_FULL")
	})
	t.Run("HELPER_EXIT", func(t *testing.T) {
		h := start(t, fakeConfig{}, nil)
		h.ready()
		h.s.mu.Lock()
		passt := h.s.m.passt
		h.s.mu.Unlock()
		passt.kill()
		if f := h.ends("HELPER_EXIT"); !strings.Contains(f.Message, "passt") {
			t.Fatalf("message %q", f.Message)
		}
	})
	for _, c := range []struct {
		name, reason, message string
		cfg                   fakeConfig
		tweak                 func(*supervisor)
	}{
		{"guest breach", "NETWORK_UNCONFINED", "10.66.0.3:6443", fakeConfig{Breach: true}, nil},
		{"expiring evaluation", "IMAGE_EXPIRED", "expires in 5 days", fakeConfig{EvalDays: 5.5}, nil},
		{"free space", "GUEST_CHECK_FAILED", "C:", fakeConfig{FreeBytes: bakedFree - 2<<30}, nil},
		{"secure boot", "GUEST_CHECK_FAILED", "Secure Boot", fakeConfig{Profile: "win11-dev"}, nil},
		// The checks run side by side, and a breach is the reason whatever else failed with it.
		{"breach beside secure boot", "NETWORK_UNCONFINED", "10.66.0.3:6443", fakeConfig{Profile: "win11-dev", Breach: true}, nil},
		{"expiring beside free space", "GUEST_CHECK_FAILED", "C:", fakeConfig{EvalDays: 5.5, FreeBytes: bakedFree - 2<<30}, nil},
		{"restore", "RESTORE_FAILED", "does not match", fakeConfig{RestoreFails: true}, nil},
		{"no agent", "BOOT_TIMEOUT", "did not answer", fakeConfig{NoAgent: true}, func(s *supervisor) { s.set.bootLimit = time.Second }},
		{"outer listener", "NETWORK_UNCONFINED", "listening", fakeConfig{}, func(s *supervisor) {
			s.census = func() ([]string, error) { return []string{"tcp 0.0.0.0:5900"}, nil }
		}},
		{"kvm", "KVM_UNAVAILABLE", "KVM", fakeConfig{}, func(s *supervisor) { s.kvm = "/nonexistent/kvm" }},
		// A lab's clock offset is what set-time and the skew check aim at: a guest left on the Pod's clock fails it.
		{"clock offset", "GUEST_CHECK_FAILED", "off after set-time", fakeConfig{}, func(s *supervisor) { s.set.clockOffset = time.Hour }},
	} {
		t.Run(c.name, func(t *testing.T) {
			h := start(t, c.cfg, c.tweak)
			if f := h.ends(c.reason); !strings.Contains(f.Message, c.message) {
				t.Fatalf("message %q, want %q in it", f.Message, c.message)
			}
		})
	}
}

// hasSteps checks that the proof times each of names and that the steps fit in its total.
func hasSteps(t *testing.T, pr proof, names ...string) {
	t.Helper()
	if _, err := time.Parse(time.RFC3339Nano, pr.StartedAt); err != nil {
		t.Fatalf("startedAt %q: %v", pr.StartedAt, err)
	}
	for _, n := range names {
		if v, ok := pr.StepsMs[n]; !ok || v < 0 {
			t.Fatalf("step %s missing or negative in %v", n, pr.StepsMs)
		}
	}
	if pr.SinceStartMs < pr.ReadyMs {
		t.Fatalf("sinceStartMs %d is less than readyMs %d", pr.SinceStartMs, pr.ReadyMs)
	}
}

// TestGuestChecksRunSideBySide: with each guest check taking 300 ms, the hook and the network check still run in
// order (600 ms), and the rest beside them, so the checks take about 600 ms, not the 1.5 s of one after another.
func TestGuestChecksRunSideBySide(t *testing.T) {
	h := start(t, fakeConfig{DelayMs: 300}, nil)
	h.ready()
	var pr proof
	if err := json.Unmarshal([]byte(strings.TrimSpace(h.out.String())), &pr); err != nil {
		t.Fatalf("the ready proof %q: %v", h.out.String(), err)
	}
	st := pr.StepsMs
	if st["postRestoreAndNetwork"] < 600 || st["network"] < 300 || st["evaluation"] < 300 || st["secureBoot"] < 300 {
		t.Fatalf("steps %v", st)
	}
	if st["checks"] >= 1200 {
		t.Fatalf("the checks took %d ms: they ran one after another (%v)", st["checks"], st)
	}
}

// TestNetworkRetry covers check 5's one retry: a public resolver lost once still gives a ready machine, with only the
// public probes asked again; lost twice ends it as before; a breach ends it at the first call, with no second.
func TestNetworkRetry(t *testing.T) {
	calls := func(t *testing.T, log string) []string {
		t.Helper()
		b, err := os.ReadFile(log)
		if err != nil {
			t.Fatal(err)
		}
		return strings.Split(strings.TrimSpace(string(b)), "\n")
	}
	full, public := regexp.MustCompile(`^blocked=[1-9]\d* resolvers=[1-9]`), regexp.MustCompile(`^blocked=0 resolvers=[1-9]\d* host=one\.one\.one\.one url=https://one\.one\.one\.one/$`)
	t.Run("lost once", func(t *testing.T) {
		log := filepath.Join(t.TempDir(), "network.log")
		h := start(t, fakeConfig{PublicLost: 1, NetworkLog: log}, nil)
		h.ready()
		var pr proof
		if err := json.Unmarshal([]byte(strings.TrimSpace(h.out.String())), &pr); err != nil {
			t.Fatalf("the ready proof %q: %v", h.out.String(), err)
		}
		if !strings.Contains(pr.Network, "endpoints blocked, public DNS and HTTPS work at the second try (the first: the public resolver 8.8.8.8 did not answer") {
			t.Fatalf("network %q", pr.Network)
		}
		if c := calls(t, log); len(c) < 2 || !full.MatchString(c[0]) || !public.MatchString(c[1]) {
			t.Fatalf("network calls %q: want the full check, then the public probes alone", c)
		}
	})
	t.Run("lost twice", func(t *testing.T) {
		log := filepath.Join(t.TempDir(), "network.log")
		h := start(t, fakeConfig{PublicLost: 2, NetworkLog: log}, nil)
		if f := h.ends("GUEST_CHECK_FAILED"); f.Message != "The guest's public network failed: the public resolver 8.8.8.8 did not answer: read udp4: i/o timeout" {
			t.Fatalf("message %q", f.Message)
		}
		if c := calls(t, log); len(c) != 2 || !full.MatchString(c[0]) || !public.MatchString(c[1]) {
			t.Fatalf("network calls %q", c)
		}
	})
	t.Run("breach", func(t *testing.T) {
		log := filepath.Join(t.TempDir(), "network.log")
		h := start(t, fakeConfig{Breach: true, PublicLost: 1, NetworkLog: log}, nil)
		h.ends("NETWORK_UNCONFINED")
		if c := calls(t, log); len(c) != 1 || !full.MatchString(c[0]) {
			t.Fatalf("network calls %q: a breach must get no second call", c)
		}
	})
}

// TestEvaluationReuseOnReset: a create asks the guest for the evaluation clock; a reset takes the last reading less
// the time since instead, with the same 14-day rule; the five-minute re-check still asks the guest and ends the
// machine at 0 days.
func TestEvaluationReuseOnReset(t *testing.T) {
	setup := func(t *testing.T) (h *harness, evalFile, evalLog string) {
		dir := t.TempDir()
		evalFile, evalLog = filepath.Join(dir, "days"), filepath.Join(dir, "evaluations")
		if err := os.WriteFile(evalFile, []byte("60"), 0o600); err != nil {
			t.Fatal(err)
		}
		h = start(t, fakeConfig{EvalFile: evalFile, EvalLog: evalLog}, nil)
		h.ready()
		return h, evalFile, evalLog
	}
	reads := func(t *testing.T, log string) int {
		t.Helper()
		b, err := os.ReadFile(log)
		if err != nil {
			t.Fatal(err)
		}
		return strings.Count(string(b), "evaluation\n")
	}
	lastProof := func(t *testing.T, h *harness) proof {
		t.Helper()
		lines := strings.Split(strings.TrimSpace(h.out.String()), "\n")
		var pr proof
		if err := json.Unmarshal([]byte(lines[len(lines)-1]), &pr); err != nil {
			t.Fatalf("proof %q: %v", lines[len(lines)-1], err)
		}
		return pr
	}
	// Short names: the subtest's name is in t.TempDir, and swtpm's socket path must fit sun_path.
	t.Run("reuse", func(t *testing.T) {
		h, evalFile, evalLog := setup(t)
		if pr := lastProof(t, h); pr.EvaluationReused || pr.EvaluationReadAgeS != nil || pr.EvaluationDaysLeft != 60 || reads(t, evalLog) != 1 {
			t.Fatalf("the create's check 6: reused %v, %v days, %d guest reads", pr.EvaluationReused, pr.EvaluationDaysLeft, reads(t, evalLog))
		}
		// The guest would now say 5 days, under the 14-day rule: a reset that asked it would fail.
		if err := os.WriteFile(evalFile, []byte("5"), 0o600); err != nil {
			t.Fatal(err)
		}
		// The reading is made two days old: the reset counts them off and says how old the reading is.
		h.s.mu.Lock()
		h.s.evalReadAt = h.s.evalReadAt.Add(-48 * time.Hour)
		h.s.mu.Unlock()
		if code, _, errs := h.ctl(nil, "reset", strings.Repeat("a", 32)); code != 0 {
			t.Fatalf("reset: %d %s", code, errs)
		}
		pr := lastProof(t, h)
		if pr.Generation != 1 || !pr.EvaluationReused || pr.EvaluationDaysLeft != 58 || reads(t, evalLog) != 1 {
			t.Fatalf("the reset's check 6: generation %d, reused %v, %v days, %d guest reads", pr.Generation, pr.EvaluationReused, pr.EvaluationDaysLeft, reads(t, evalLog))
		}
		if a := pr.EvaluationReadAgeS; a == nil || *a < 48*3600 || *a > 48*3600+60 {
			t.Fatalf("the reading's age: %v", a)
		}
		if err := os.WriteFile(evalFile, []byte("0"), 0o600); err != nil {
			t.Fatal(err)
		}
		h.s.mu.Lock()
		m := h.s.m
		h.s.mu.Unlock()
		if f := failureOf(h.s.reprobe(m)); f == nil || f.Reason != "IMAGE_EXPIRED" || !strings.Contains(f.Message, "has expired") || reads(t, evalLog) != 2 {
			t.Fatalf("the re-check after the reset: %v, %d guest reads", f, reads(t, evalLog))
		}
	})
	t.Run("under14", func(t *testing.T) {
		h, evalFile, evalLog := setup(t)
		if err := os.WriteFile(evalFile, []byte("13.5"), 0o600); err != nil {
			t.Fatal(err)
		}
		h.s.mu.Lock()
		m := h.s.m
		h.s.mu.Unlock()
		if err := h.s.reprobe(m); err != nil {
			t.Fatalf("the re-check at 13.5 days: %v", err)
		}
		_, _, _ = h.ctl(nil, "reset", strings.Repeat("b", 32))
		if f := h.ends("RESET_FAILED"); !strings.Contains(f.Message, "expires in 13 days") || reads(t, evalLog) != 2 {
			t.Fatalf("message %q, %d guest reads", f.Message, reads(t, evalLog))
		}
	})
}

// TestEvaluationExpiry covers check 6 at startup (below minEvalDays) and the five-minute re-check, which runs with no
// minimum: an evaluation with no time left must end the machine, and a few hours' margin must not.
func TestEvaluationExpiry(t *testing.T) {
	t.Run("startup below minEvalDays", func(t *testing.T) {
		h := start(t, fakeConfig{EvalDays: 13.5}, nil)
		if f := h.ends("IMAGE_EXPIRED"); !strings.Contains(f.Message, "expires in 13 days") {
			t.Fatalf("message %q", f.Message)
		}
	})
	for _, c := range []struct {
		name, days string
		expired    bool
	}{
		{"periodic re-check at 0 days", "0", true},
		{"periodic re-check at 0.5 days", "0.5", false},
	} {
		t.Run(c.name, func(t *testing.T) {
			evalFile := filepath.Join(t.TempDir(), "days")
			if err := os.WriteFile(evalFile, []byte("90"), 0o600); err != nil {
				t.Fatal(err)
			}
			h := start(t, fakeConfig{EvalFile: evalFile}, nil)
			h.ready()
			if err := os.WriteFile(evalFile, []byte(c.days), 0o600); err != nil {
				t.Fatal(err)
			}
			h.s.mu.Lock()
			m := h.s.m
			h.s.mu.Unlock()
			err := h.s.reprobe(m)
			if !c.expired {
				if err != nil {
					t.Fatalf("the re-check failed at %s days: %v", c.days, err)
				}
				return
			}
			if err == nil {
				t.Fatalf("the re-check at %s days did not fail", c.days)
			}
			if f := failureOf(err); f.Reason != "IMAGE_EXPIRED" || !strings.Contains(f.Message, "has expired") {
				t.Fatalf("re-check at %s days: %v", c.days, err)
			}
		})
	}
}

func TestSecureBootProfile(t *testing.T) {
	h := start(t, fakeConfig{Profile: "win11-dev", SecureBootOK: true}, nil)
	h.ready()
	h.s.mu.Lock()
	swtpm := h.s.m.swtpm
	h.s.mu.Unlock()
	if swtpm == nil {
		t.Fatal("win11-dev runs without swtpm")
	}
	if _, err := os.Stat(filepath.Join(h.p.tpm(), "tpm2-00.permall")); err != nil {
		t.Fatalf("the TPM state was not copied: %v", err)
	}
	if fi, err := os.Stat(h.p.swtpm()); err != nil || fi.Mode().Perm() != 0o600 {
		t.Fatalf("the swtpm socket: %v %v", fi.Mode(), err)
	}
	swtpm.kill()
	h.ends("HELPER_EXIT")
}

func TestCanary(t *testing.T) {
	r := setup(t)
	h := start(t, fakeConfig{}, nil) // only for its files; the canary below is a second supervisor
	h.ready()
	h.cancel()
	<-h.done
	h.done <- nil
	var out syncBuffer
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	s := newSupervisor(ctx, h.p, h.s.img, h.s.prof, h.s.set, r, log.New(io.Discard, "", 0), &out)
	s.outer = func(context.Context) error { return nil }
	s.census = func() ([]string, error) { return nil, nil }
	s.kvm = os.DevNull
	err := s.run(ctx, true)
	s.shutdown()
	if err != nil || !strings.Contains(out.String(), `"event":"ready"`) || s.status().Phase != "stopping" {
		t.Fatalf("canary: %v %q %+v", err, out.String(), s.status())
	}
}

func TestOuterProofRetriesEarlyBreach(t *testing.T) {
	calls := 0
	s := &supervisor{census: func() ([]string, error) { return nil, nil }}
	s.outer = func(context.Context) error {
		calls++
		if calls <= 2 {
			return fmt.Errorf("%w: the CNI is attaching", probe.ErrBreach)
		}
		return nil
	}
	if err := s.outerProof(context.Background()); err != nil || calls != 4 {
		t.Fatalf("%v after %d probes", err, calls)
	}
}

func TestTermination(t *testing.T) {
	path := filepath.Join(t.TempDir(), "termination-log")
	b := terminate(path, failed("DISK_FULL", "The machine's disk is full."))
	got, _ := os.ReadFile(path)
	if string(got) != string(b) || string(b) != `{"reason":"DISK_FULL","message":"The machine's disk is full."}` {
		t.Fatalf("%s", got)
	}
	b = terminate(path, failed("QEMU_EXIT", strings.Repeat("x", 4000)))
	if len(b) > 2048 || !strings.Contains(string(b), "QEMU_EXIT") {
		t.Fatalf("%d bytes: %.80s", len(b), b)
	}
	if b = terminate(path, errors.New("boom")); !strings.Contains(string(b), "INIT_FAILED") {
		t.Fatalf("%s", b)
	}
}

func TestArgv(t *testing.T) {
	p := paths{base: "/opt/orbit/base", scratch: "/scratch"}
	img := image{Profile: "win11-dev", Machine: "pc-q35-10.0", CPU: "Skylake-Client-v4", CPUs: 4, MemoryMiB: 6144}
	win11 := strings.Join(qemuArgs(machineSpec{img: img, prof: profiles["win11-dev"], p: p, disk: p.overlay(), vars: p.vars(), incoming: true}), " ")
	for _, want := range []string{
		"-machine pc-q35-10.0,accel=kvm,smm=on", "-cpu Skylake-Client-v4,hv_relaxed,", "-smp 4 -m 6144", "-device VGA,xres=1920,yres=1080", "-display none -vnc none -monitor none",
		"-incoming defer", "-sandbox on,obsolete=deny,elevateprivileges=deny,spawn=deny,resourcecontrol=deny",
		"name=org.orbit.agent.0", "path=/scratch/run/agent.sock", "file=/scratch/disk.qcow2,", "romfile=,",
		"OVMF_CODE_4M.secboot.fd", "file=/scratch/vars.fd", "tpm-crb", "property=secure,value=on", "-nodefaults",
	} {
		if !strings.Contains(win11, want) {
			t.Errorf("win11-dev argv lacks %q:\n%s", want, win11)
		}
	}
	passt := strings.Join(passtArgs(p), " ")
	for _, want := range []string{"--no-map-gw", "-t none", "-u none", "--socket /scratch/run/passt.sock", "-a 10.0.2.15", "-g 10.0.2.2"} {
		if !strings.Contains(passt, want) {
			t.Errorf("passt argv lacks %q: %s", want, passt)
		}
	}
	if sw := strings.Join(swtpmArgs(p), " "); !strings.Contains(sw, "path=/scratch/run/swtpm.sock,mode=0600") || !strings.Contains(sw, "--tpm2") {
		t.Errorf("swtpm argv %s", sw)
	}
}

func TestSettingsAndImage(t *testing.T) {
	env := map[string]string{"ORBIT_SANDBOX_PROBE_TARGETS": "10.66.0.3:6443", "ORBIT_SANDBOX_CLUSTER_DNS": "10.43.0.10",
		"ORBIT_SANDBOX_RESOLVERS": "1.1.1.1,8.8.8.8"}
	get := func(k string) string { return env[k] }
	if s, err := readSettings(get); err != nil || s.bootLimit != 60*time.Second || len(s.network.Targets) != 1 {
		t.Fatalf("%+v %v", s, err)
	}
	env["ORBIT_WINDOWS_BOOT_TIMEOUT_SECONDS"] = "90"
	if s, err := readSettings(get); err != nil || s.bootLimit != 90*time.Second {
		t.Fatalf("%+v %v", s, err)
	}
	for _, bad := range []string{"0", "3601", "1.5", "x"} {
		env["ORBIT_WINDOWS_BOOT_TIMEOUT_SECONDS"] = bad
		if _, err := readSettings(get); err == nil {
			t.Errorf("boot timeout %q was taken", bad)
		}
	}
	delete(env, "ORBIT_WINDOWS_BOOT_TIMEOUT_SECONDS")
	env["ORBIT_WINDOWS_CLOCK_OFFSET_SECONDS"] = "2592000"
	if s, err := readSettings(get); err != nil || s.clockOffset != 30*24*time.Hour {
		t.Fatalf("%+v %v", s, err)
	}
	for _, bad := range []string{"-1", "3456001", "1.5", "x"} {
		env["ORBIT_WINDOWS_CLOCK_OFFSET_SECONDS"] = bad
		if _, err := readSettings(get); err == nil {
			t.Errorf("clock offset %q was taken", bad)
		}
	}
	delete(env, "ORBIT_WINDOWS_CLOCK_OFFSET_SECONDS")
	for raw, ok := range map[string]bool{"": true, "4": true, "2": false, "8": false, "../4": false} {
		env["ORBIT_WINDOWS_CORES"] = raw
		if s, err := readSettings(get); (err == nil) != ok || ok && s.cores != raw {
			t.Errorf("%q cores: %q, %v", raw, s.cores, err)
		}
	}
	dir := t.TempDir()
	p := paths{base: dir}
	for raw, ok := range map[string]bool{
		`{"profile":"win11-dev","machine":"pc-q35-10.0","cpu":"Skylake-Client-v4","cpus":4,"memoryMiB":6144,"bakedFreeBytes":1}`: true,
		`{"profile":"win11-dev","machine":"pc-q35-10.0","cpu":"Skylake-Client-v4","cpus":4,"bakedFreeBytes":1}`:                  false,
		`{"profile":"win10","machine":"pc-q35-10.0","cpu":"Skylake-Client-v4","cpus":4,"memoryMiB":6144,"bakedFreeBytes":1}`:     false,
		`{"profile":"win11-dev","machine":"","cpu":"Skylake-Client-v4","cpus":4,"memoryMiB":6144,"bakedFreeBytes":1}`:            false,
		`{"profile":"win11-dev"`: false,
	} {
		_ = os.WriteFile(p.imageConfig(), []byte(raw), 0o600)
		if _, _, err := readImage(p); (err == nil) != ok {
			t.Errorf("%s: %v", raw, err)
		}
	}
}

func TestRecordsFromTheAgentAreBounded(t *testing.T) {
	// A record over 32 KiB, or output before started, ends the machine with AGENT_PROTOCOL.
	pid1, guest := net.Pipe()
	defer guest.Close()
	l := agentlink.New(pid1, "s1")
	defer l.Close()
	go func() {
		// The fake guest opens nothing; it reads PID 1's open, then answers on that stream with a huge record.
		f, err := wire.ReadFrame(guest, wire.MaxOpenPayload)
		if err != nil {
			return
		}
		b, _ := json.Marshal(wire.Control{Started: &wire.Started{ID: "0123456789abcdef"}})
		guest.Write(wire.AppendFrame(nil, wire.Frame{Stream: f.Stream, Kind: wire.KindControl, Payload: b}))
		guest.Write(wire.AppendFrame(nil, wire.Frame{Stream: f.Stream, Kind: wire.KindStdout, Payload: make([]byte, wire.MaxRecord+1)}))
		io.Copy(io.Discard, guest)
	}()
	st, err := l.Open(wire.Request{Op: "run", Argv: []string{"x"}})
	if err != nil {
		t.Fatal(err)
	}
	rc := &relayCall{s: &supervisor{commands: map[string]int{}}, st: st, link: l, req: wire.Request{Op: "run"}}
	client, server := socketPair(t)
	defer client.Close()
	rc.c = server
	go func() {
		buf := make([]byte, ctl.MaxPacket+1)
		for {
			if _, err := ctl.ReadPacket(client, buf); err != nil {
				return
			}
		}
	}()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	for {
		ev, err := st.Recv(ctx)
		if err != nil {
			t.Fatalf("no protocol failure: %v", err)
		}
		if rc.forward(ev) {
			break
		}
	}
	if f := failureOf(l.Classify()); f.Reason != "AGENT_PROTOCOL" || !strings.Contains(f.Message, "record of 32769 bytes") {
		t.Fatalf("%v", f)
	}
}

func socketPair(t *testing.T) (*net.UnixConn, *net.UnixConn) {
	fds, err := syscall.Socketpair(syscall.AF_UNIX, syscall.SOCK_SEQPACKET|syscall.SOCK_CLOEXEC, 0)
	if err != nil {
		t.Fatal(err)
	}
	conn := func(fd int) *net.UnixConn {
		f := os.NewFile(uintptr(fd), "seqpacket")
		defer f.Close()
		c, err := net.FileConn(f)
		if err != nil {
			t.Fatal(err)
		}
		return c.(*net.UnixConn)
	}
	return conn(fds[0]), conn(fds[1])
}

func TestOversizedPacketIsRefused(t *testing.T) {
	client, server := socketPair(t)
	defer client.Close()
	defer server.Close()
	if _, err := client.Write(make([]byte, ctl.MaxPacket+1)); err != nil {
		t.Fatal(err)
	}
	if _, err := ctl.ReadPacket(server, make([]byte, ctl.MaxPacket+1)); !errors.Is(err, ctl.ErrOversized) {
		t.Fatalf("%v, want errOversized", err)
	}
}
