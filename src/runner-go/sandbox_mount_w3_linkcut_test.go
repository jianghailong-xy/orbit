//go:build linux

package main

import (
	"bytes"
	"cmp"
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"testing"
	"time"

	"github.com/coder/websocket"
	"golang.org/x/sys/unix"
	"orbit/mountfs"
)

// TestMountW3LinkCut is the automated check of the project criterion for write-behind (plan W3,
// 2FYV8j7qZ0B9xONU6V9toO): no command is reported finished while a change it made is neither
// applied on the runner nor named as refused or lost in its result, including when the link is cut
// mid-command. A 5,000-file create and a 100 MiB write run as sandbox commands through the real
// `orbit sandbox exec` path (hold the mount, run, drain, report) on the real sandbox-init daemon
// over a real /dev/fuse mount, against the real runner file server, mount client and job service,
// through a relay this test cuts partway through each command:
//
//   - transient: the link is back within the reattach limit L, and every change is applied;
//   - daemon-gives-up: the daemon's L runs out first, and its list of the changes it had not applied
//     comes back with the runner's reattach;
//   - both-give-up: the runner gives up too, and the list comes from the sandbox once it is back;
//   - never-back: the sandbox stays out of reach, and the result says changes may be missing;
//   - daemon-killed: the daemon is SIGKILLed while the link is down, before it can leave its list,
//     and the list comes from the ledger it kept as it answered each change;
//   - sandbox-back-later and killed-back-later: as never-back and daemon-killed, but the sandbox is
//     back only after the command's result said changes may be missing; a notice in the session
//     then names them (the owner's decision of 2026-12-10, "Name them later").
//
// Each runs on a standing mount and on a per-call one. The command's result is what the CLI
// printed and the status it exited with.
func TestMountW3LinkCut(t *testing.T) {
	if os.Geteuid() != 0 {
		t.Skip("a real /dev/fuse mount needs root")
	}
	if _, err := os.Stat("/dev/fuse"); err != nil {
		t.Skip("/dev/fuse is not available:", err)
	}
	daemonBin := buildW3DaemonBinary(t)
	// The daemon's L runs out when the test says (SIGUSR1); the runner's, and its wait for a list,
	// are cut short. Registered first, the restore runs after every harness has stopped.
	limit, wait, every := mountReattachLimit, unappliedListWait, unappliedFetchEvery
	t.Cleanup(func() { mountReattachLimit, unappliedListWait, unappliedFetchEvery = limit, wait, every })
	mountReattachLimit, unappliedListWait, unappliedFetchEvery = 3*time.Second, 6*time.Second, time.Second

	for _, standing := range []bool{true, false} {
		kind := "per-call"
		if standing {
			kind = "standing"
		}
		for _, w := range w3Workloads {
			for _, cut := range w3Cuts {
				t.Run(kind+"/"+w.name+"/"+cut.name, func(t *testing.T) {
					h := startW3Harness(t, daemonBin, standing)
					r := h.command(t, standing, w, cut)
					r.check(t, h, cut)
				})
			}
		}
	}

	t.Run("standing/refusals-and-append-at-most-once", func(t *testing.T) {
		h := startW3Harness(t, daemonBin, true)
		var wantLog strings.Builder
		h.setWorkload(func(root string) (string, int) {
			if err := os.WriteFile(filepath.Join(root, "allowed.txt"), []byte("ok\n"), 0o644); err != nil {
				return err.Error(), 1
			}
			// The daemon refuses fixed denied names at the call, before creating a journal entry.
			for _, name := range []string{".claude", ".husky"} {
				f, err := os.OpenFile(filepath.Join(root, name), os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o644)
				if err == nil {
					_ = f.Close()
				}
				if !errors.Is(err, syscall.EACCES) {
					return fmt.Sprintf("create %s: %v, want EACCES", name, err), 1
				}
			}
			// Appends sent again after a reattach are applied once.
			af, err := os.OpenFile(filepath.Join(root, "append.log"), os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o644)
			if err != nil {
				return err.Error(), 1
			}
			defer af.Close()
			for i := 0; i < 200; i++ {
				if i == 80 {
					h.goCut(func() { h.cutFor(150 * time.Millisecond) })
				}
				line := fmt.Sprintf("line-%04d\n", i)
				if _, err := af.Write([]byte(line)); err != nil {
					return err.Error(), 1
				}
				wantLog.WriteString(line)
			}
			return "", 0
		})
		stdout, stderr, code := h.exec(t, true)
		h.mu.Lock()
		defer h.mu.Unlock()
		if code != 0 {
			t.Fatalf("exit %d, stdout %q, stderr %q", code, stdout, stderr)
		}
		if got, err := os.ReadFile(filepath.Join(h.wt.Path, "allowed.txt")); err != nil || string(got) != "ok\n" {
			t.Fatalf("allowed.txt = %q, %v", got, err)
		}
		for _, name := range []string{".claude", ".husky"} {
			if _, err := os.Stat(filepath.Join(h.wt.Path, name)); !errors.Is(err, os.ErrNotExist) {
				t.Fatalf("%s is on the runner: %v", name, err)
			}
		}
		if got, err := os.ReadFile(filepath.Join(h.wt.Path, "append.log")); err != nil || string(got) != wantLog.String() {
			t.Fatalf("append.log has %d bytes, want %d: an append was applied twice or not at all", len(got), wantLog.Len())
		}
		if h.reattaches.Load() == 0 {
			t.Fatal("the link was cut but the mount never reattached")
		}
	})
}

// w3Change is one change a command reported as done: the file or directory at path, or the bytes at
// offset in it.
type w3Change struct {
	path   string
	dir    bool
	offset int64
	whole  bool // the file holds exactly want()
	want   func() []byte
}

// on says whether the change is on the runner's worktree.
func (c w3Change) on(root string, files map[string][]byte) bool {
	if c.dir {
		st, err := os.Stat(filepath.Join(root, c.path))
		return err == nil && st.IsDir()
	}
	b, ok := files[c.path]
	if !ok {
		var err error
		if b, err = os.ReadFile(filepath.Join(root, c.path)); err != nil {
			b = nil
		}
		files[c.path] = b
	}
	if b == nil {
		return false
	}
	want := c.want()
	if c.whole {
		return bytes.Equal(b, want)
	}
	end := c.offset + int64(len(want))
	return end <= int64(len(b)) && bytes.Equal(b[c.offset:end], want)
}

// w3Workload is a command: it makes its changes under root, the worktree as the sandbox sees it,
// calls cut once partway, and stops at its first error, as `set -e` would.
type w3Workload struct {
	name string
	run  func(root string, cut func()) ([]w3Change, error)
}

var w3Workloads = []w3Workload{
	{"create-5000-files", func(root string, cut func()) ([]w3Change, error) {
		if err := os.Mkdir(filepath.Join(root, "batch"), 0o755); err != nil {
			return nil, err
		}
		done := []w3Change{{path: "batch", dir: true}}
		for i := 0; i < 5000; i++ {
			name := fmt.Sprintf("batch/f%04d.txt", i)
			if i == 800 {
				// Open before cutting so the write lands in the journal after the link is down:
				// with W4 batching over a 25 MB/s relay, earlier files can otherwise all drain
				// before f0800's LOOKUP blocks on freshness under host load.
				f, err := os.OpenFile(filepath.Join(root, name), os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o644)
				if err != nil {
					return done, fmt.Errorf("%s: %w", name, err)
				}
				cut()
				_, werr := f.Write(w3FilePayload(i))
				cerr := f.Close()
				if werr != nil {
					return done, fmt.Errorf("%s: %w", name, werr)
				}
				if cerr != nil {
					return done, fmt.Errorf("%s: %w", name, cerr)
				}
			} else if err := os.WriteFile(filepath.Join(root, name), w3FilePayload(i), 0o644); err != nil {
				return done, fmt.Errorf("%s: %w", name, err)
			}
			done = append(done, w3Change{path: name, whole: true, want: func() []byte { return w3FilePayload(i) }})
		}
		return done, nil
	}},
	{"write-100-MiB", func(root string, cut func()) ([]w3Change, error) {
		f, err := os.OpenFile(filepath.Join(root, "big.bin"), os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o644)
		if err != nil {
			return nil, err
		}
		defer f.Close()
		done := []w3Change{{path: "big.bin", want: func() []byte { return nil }}}
		chunk := make([]byte, 1<<20)
		for m := 0; m < 100; m++ {
			if m == 20 {
				cut()
			}
			fillMiBChunk(chunk, m)
			if _, err := f.Write(chunk); err != nil {
				return done, fmt.Errorf("MiB %d: %w", m, err)
			}
			done = append(done, w3Change{path: "big.bin", offset: int64(m) << 20, want: func() []byte {
				b := make([]byte, 1<<20)
				fillMiBChunk(b, m)
				return b
			}})
		}
		// fsync is a drain point: it returns once every change before it reached the runner.
		if err := f.Sync(); err != nil {
			return done, fmt.Errorf("fsync: %w", err)
		}
		return done, f.Close()
	}},
}

// w3Cut cuts the link once, from inside the command, which goes on without waiting for it.
type w3Cut struct {
	name string
	at   func(h *w3Harness)
	// named: the result names every change that is not on the runner; otherwise it says changes
	// may be missing.
	named bool
	// later: the sandbox is back once the result is in, and a notice in the session names every
	// change that is not on the runner.
	later bool
}

var w3Cuts = []w3Cut{
	{"transient", func(h *w3Harness) {
		h.cutLink()
		h.goCut(func() {
			time.Sleep(250 * time.Millisecond)
			h.linkUp()
		})
	}, true, false},
	{"daemon-gives-up", func(h *w3Harness) {
		h.cutLink()
		h.goCut(func() {
			time.Sleep(150 * time.Millisecond)
			h.expireDaemon()
			h.linkUp()
		})
	}, true, false},
	{"both-give-up", func(h *w3Harness) {
		live := h.slot().serving.Load()
		h.cutLink()
		h.goCut(func() {
			time.Sleep(150 * time.Millisecond)
			h.expireDaemon()
			if live == nil {
				h.failed("no mount served the command")
				return
			}
			select {
			case <-live.done:
			case <-time.After(mountReattachLimit + 10*time.Second):
				h.failed("the runner never gave up on the mount")
			}
			// The first ask for the list finds the sandbox out of reach; a later one does not.
			time.Sleep(1500 * time.Millisecond)
			h.linkUp()
		})
	}, true, false},
	{"never-back", func(h *w3Harness) {
		h.cutLink()
		h.goCut(func() {
			time.Sleep(150 * time.Millisecond)
			h.expireDaemon()
		})
	}, false, false},
	{"daemon-killed", func(h *w3Harness) {
		h.cutLink()
		h.goCut(func() {
			time.Sleep(150 * time.Millisecond)
			h.killDaemon()
			h.linkUp()
		})
	}, true, false},
	{"sandbox-back-later", func(h *w3Harness) {
		h.cutLink()
		h.goCut(func() {
			time.Sleep(150 * time.Millisecond)
			h.expireDaemon()
		})
	}, false, true},
	{"killed-back-later", func(h *w3Harness) {
		h.cutLink()
		h.goCut(func() {
			time.Sleep(150 * time.Millisecond)
			h.killDaemon()
		})
	}, false, true},
}

// w3CommandResult is a command's changes, as it reported them, and its result, as the CLI gave it.
type w3CommandResult struct {
	done           []w3Change
	failed         error
	stdout, stderr string
	code           int
}

func (h *w3Harness) command(t *testing.T, standing bool, w w3Workload, cut w3Cut) w3CommandResult {
	var r w3CommandResult
	h.setWorkload(func(root string) (string, int) {
		var once sync.Once
		done, failed := w.run(root, func() { once.Do(func() { cut.at(h) }) })
		h.mu.Lock()
		r.done, r.failed = done, failed
		h.mu.Unlock()
		if failed != nil {
			return failed.Error() + "\n", 1
		}
		return "", 0
	})
	stdout, stderr, code := h.exec(t, standing)
	h.mu.Lock()
	defer h.mu.Unlock()
	r.stdout, r.stderr, r.code = stdout, stderr, code
	if h.cutErr != "" {
		t.Fatal(h.cutErr)
	}
	return r
}

func (r w3CommandResult) check(t *testing.T, h *w3Harness, cut w3Cut) {
	t.Helper()
	named := w3Named(r.stderr)
	unknown := strings.Contains(r.stderr, "could not say which changes were not applied")
	files := map[string][]byte{}
	onRunner, namedLost, unnamed, falseAlarms := 0, 0, 0, 0
	var missing []w3Change // not on the runner, under the unknown-loss note
	for _, c := range r.done {
		if c.on(h.wt.Path, files) {
			onRunner++
			if c.whole && named[c.path] != "" {
				falseAlarms++
			}
			continue
		}
		switch {
		case named[c.path] != "":
			namedLost++
		case !cut.named && unknown:
			unnamed++
			missing = append(missing, c)
		default:
			t.Errorf("%s was reported done by the command, is not on the runner, and its result does not name it (exit %d, stderr %.300q)", c.path, r.code, r.stderr)
			return
		}
	}
	t.Logf("%d changes reported done: %d on the runner, %d named as refused or lost, %d under the unknown-loss note; exit %d; %d reattaches; the command stopped on: %v",
		len(r.done), onRunner, namedLost, unnamed, r.code, h.reattaches.Load(), r.failed)
	if namedLost+unnamed > 0 && r.code == 0 {
		t.Errorf("a command with changes that did not reach the runner exited 0: %.300q", r.stderr)
	}
	if falseAlarms > 0 {
		t.Errorf("%d files on the runner were named as not applied", falseAlarms)
	}
	if cut.named && unknown {
		t.Errorf("the list was there to be had, yet the result says the loss is unknown: %.300q", r.stderr)
	}
	switch cut.name {
	case "transient":
		if r.code != 0 || r.failed != nil || len(named) > 0 || unknown || onRunner != len(r.done) {
			t.Errorf("after a transient cut: exit %d, error %v, stderr %.300q, %d of %d changes on the runner", r.code, r.failed, r.stderr, onRunner, len(r.done))
		}
		if h.reattaches.Load() == 0 {
			t.Error("the link was cut but the mount never reattached")
		}
	default:
		// The cut must have cost changes, or this case proves nothing.
		if namedLost+unnamed == 0 {
			t.Errorf("no change was lost to the cut (%d reported, all on the runner)", len(r.done))
		}
		if !cut.named && !unknown {
			t.Errorf("the sandbox was out of reach, yet the result does not say changes may be missing: %.300q", r.stderr)
		}
	}
	if !cut.later {
		return
	}
	if !strings.Contains(r.stderr, "a notice in this session will name them") {
		t.Errorf("the result does not say a later notice will name the changes: %.300q", r.stderr)
	}
	h.linkUp()
	notice := h.waitNotice(t, 30*time.Second)
	later := w3Named(notice)
	laterAlarms := 0
	for _, c := range r.done {
		if c.whole && later[c.path] != "" && c.on(h.wt.Path, files) {
			laterAlarms++
		}
	}
	for _, c := range missing {
		if later[c.path] == "" {
			t.Errorf("%s is not on the runner, and the later notice does not name it: %.300q", c.path, notice)
			return
		}
	}
	if laterAlarms > 0 {
		t.Errorf("the later notice names %d files that are on the runner", laterAlarms)
	}
	if !strings.Contains(notice, "`w3-workload`") {
		t.Errorf("the later notice does not name the command: %.300q", notice)
	}
	t.Logf("the later notice names %d paths for the %d changes the result could not name", len(later), len(missing))
}

// waitNotice waits for the session's first notice about a mount's late list, and returns its text.
func (h *w3Harness) waitNotice(t *testing.T, within time.Duration) string {
	t.Helper()
	deadline := time.Now().Add(within)
	for time.Now().Before(deadline) {
		h.mu.Lock()
		notices := slices.Clone(h.notices)
		h.mu.Unlock()
		if len(notices) > 0 {
			if len(notices) > 1 {
				t.Errorf("%d notices for one lost mount: %q", len(notices), notices)
			}
			return notices[0]
		}
		time.Sleep(100 * time.Millisecond)
	}
	t.Fatal("no notice named the changes once the sandbox was back")
	return ""
}

// w3Named reads the paths a command's result names, from FormatDrainNotes' lines, as "refused" or
// "lost".
func w3Named(stderr string) map[string]string {
	named := map[string]string{}
	for _, line := range strings.Split(stderr, "\n") {
		var how string
		switch {
		case strings.Contains(line, " to the worktree was refused: "), strings.Contains(line, " to the worktree were refused: "):
			how = "refused"
		case strings.Contains(line, " to the worktree was not applied: "), strings.Contains(line, " to the worktree were not applied: "):
			how = "lost"
		default:
			continue
		}
		_, list, _ := strings.Cut(line, ": ")
		for _, item := range strings.Split(list, ", ") {
			if how == "refused" {
				if i := strings.LastIndex(item, " ("); i >= 0 {
					item = item[:i]
				}
			}
			named[item] = how
		}
	}
	return named
}

func w3FilePayload(i int) []byte {
	var b bytes.Buffer
	b.WriteString(fmt.Sprintf("file-%04d:", i))
	for b.Len() < 4096 {
		b.WriteString("0123456789abcdef")
	}
	return b.Bytes()[:4096]
}

func fillMiBChunk(buf []byte, idx int) {
	tag := fmt.Sprintf("MIB-%04d:", idx)
	for off := 0; off < len(buf); off += 4096 {
		copy(buf[off:], tag)
		buf[off+len(tag)] = byte(idx ^ (off >> 12))
	}
}

func buildW3DaemonBinary(t *testing.T) string {
	t.Helper()
	bin := filepath.Join(t.TempDir(), "sandbox-init.test")
	cmd := exec.Command("go", "test", "-c", "-o", bin, ".")
	cmd.Dir = filepath.Join("..", "sandbox-init")
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("building the sandbox-init test binary: %v\n%s", err, out)
	}
	return bin
}

// w3Harness is one sandbox as the runner sees it: a relay that starts the real daemon (sandbox-init's
// TestW3LinkCutDaemon) on op=mount, relays mount-attach to its reattach socket, answers unmount as
// ctl does, and runs the command for op=run.
type w3Harness struct {
	t            *testing.T
	daemonBin    string
	wt           *Worktree
	point        string
	records      string // ctl's mount records directory: <id>.lost.json and <id>.lost.log
	initSock     string
	reattachSock string
	readyPath    string
	srv          *fakeRelay
	svc          *bgJobService
	mu           sync.Mutex
	daemon       *exec.Cmd
	exited       chan struct{} // closed once the daemon has exited
	activeWS     *websocket.Conn
	activeUnix   net.Conn
	mountID      string // the mount the running daemon serves
	down         bool   // the sandbox is out of reach: every mount operation is refused
	workload     func(root string) (stdout string, code int)
	reattaches   atomic.Int32
	cuts         sync.WaitGroup // the cut in progress: the command's result is read once it is over
	cutErr       string
	notices      []string // the session's notices about a mount's late list
	// rateMBps is the relay's rate toward and from the daemon, in MB/s (25 when empty): a low one is a sandbox slow to
	// take what the runner sends.
	rateMBps string
}

func startW3Harness(t *testing.T, daemonBin string, standing bool) *w3Harness {
	t.Helper()
	// The runner's worktree on /dev/shm stays clear of the file server's free-space floor (4 GiB at least). A
	// container's own /dev/shm is 64 MiB, which these trees do not fit.
	base := t.TempDir()
	var shm unix.Statfs_t
	if err := unix.Statfs("/dev/shm", &shm); err == nil && shm.Bavail*uint64(shm.Bsize) > 5<<30 {
		if d, err := os.MkdirTemp("/dev/shm", "w3lc-*"); err == nil {
			base = d
			t.Cleanup(func() { _ = os.RemoveAll(d) })
		}
	}
	h := &w3Harness{
		t:            t,
		daemonBin:    daemonBin,
		wt:           &Worktree{Path: filepath.Join(base, "wt"), Session: "sW3LC"},
		point:        filepath.Join(base, "mnt"),
		records:      filepath.Join(base, "records"),
		initSock:     filepath.Join(base, "init.sock"),
		reattachSock: filepath.Join(base, "reattach.sock"),
		readyPath:    filepath.Join(base, "ready"),
	}
	for _, dir := range []string{h.wt.Path, h.point, h.records} {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	h.srv = newFakeRelay(t, func(_ int, w http.ResponseWriter, r *http.Request) { h.handleRelay(w, r) })
	t.Cleanup(registerMainCheckoutNotices(h.wt.Session, func(_, eventType string, payload map[string]interface{}) {
		if eventType == evSystem && payload["subtype"] == "sandbox_mount_unapplied" {
			h.mu.Lock()
			h.notices = append(h.notices, fmt.Sprint(payload["notice"]))
			h.mu.Unlock()
		}
	}))
	configureCLITestRunner(t, h.srv.srv.URL)

	ctx, cancel := context.WithCancel(t.Context())
	mode := &sessionLiveMode{orbitMode: "auto", orbitKnown: true}
	h.svc = &bgJobService{
		sessionID:    h.wt.Session,
		job:          &ClaimedSession{SessionID: h.wt.Session, WT: h.wt, SandboxEnabled: true, liveMode: mode},
		liveMode:     mode,
		mode:         mode.current,
		mountCtx:     ctx,
		scratchDir:   filepath.Join(base, "scratch"),
		sessionEnded: make(chan struct{}),
		t:            NewTransport(h.srv.srv.URL, "runner-secret"),
		token:        "w3-linkcut-token",
	}
	sockDir := shortSocketDir(t)
	sockPath := filepath.Join(sockDir, "jobs.sock")
	stopSock, err := startBgJobService(ctx, h.svc, sockPath, filepath.Join(sockDir, "token"))
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv(envBgSocket, sockPath)
	t.Setenv(envBgToken, h.svc.token)
	t.Cleanup(func() {
		h.linkUp()
		cancel()
		h.svc.stopSessionMounts()
		stopSock()
		h.mu.Lock()
		cmd, exited := h.daemon, h.exited
		h.mu.Unlock()
		if cmd != nil {
			_ = cmd.Process.Signal(syscall.SIGTERM)
			select {
			case <-exited:
			case <-time.After(5 * time.Second):
				_ = cmd.Process.Kill()
				<-exited
			}
		}
		_ = syscall.Unmount(h.point, syscall.MNT_DETACH)
	})
	if standing {
		if _, _, err := h.slot().acquire(mountOptions{Mode: mountRW}, true); err != nil {
			t.Fatal(err)
		}
		linkWaitFor(t, 5*time.Second, "write-behind on the standing mount", func() bool {
			live := h.slot().serving.Load()
			return live != nil && live.server.WriteBehind()
		})
	}
	return h
}

func (h *w3Harness) slot() *sessionMount {
	m, err := h.svc.mountSlot(testSandbox)
	if err != nil {
		h.t.Fatal(err)
	}
	return m
}

func (h *w3Harness) setWorkload(run func(root string) (string, int)) {
	h.mu.Lock()
	h.workload = run
	h.mu.Unlock()
}

// exec runs the command as a session's bg_run {sandbox} does: `orbit sandbox exec`, with a per-call
// mount unless a standing one serves.
func (h *w3Harness) exec(t *testing.T, standing bool) (stdout, stderr string, code int) {
	t.Helper()
	args := []string{"exec", testSandbox}
	if !standing {
		args = append(args, "--mount=read-write")
	}
	args = append(args, "--", "w3-workload")
	var out, errOut bytes.Buffer
	err := cmdSandboxCLI(args, nil, &out, &errOut)
	h.cuts.Wait()
	var exit *cliExitError
	switch {
	case err == nil:
	case errors.As(err, &exit):
		code = exit.code
		if exit.err != nil {
			fmt.Fprintln(&errOut, exit.err)
		}
	default:
		t.Fatalf("orbit sandbox exec: %v", err)
	}
	return out.String(), errOut.String(), code
}

// goCut runs a cut beside the command, which goes on without waiting for it.
func (h *w3Harness) goCut(cut func()) {
	h.cuts.Add(1)
	go func() {
		defer h.cuts.Done()
		cut()
	}()
}

// failed records what went wrong in a cut, for the test to report once the command is over.
func (h *w3Harness) failed(why string) {
	h.mu.Lock()
	if h.cutErr == "" {
		h.cutErr = why
	}
	h.mu.Unlock()
}

// cutFor takes the link down for d: within L, the mount reattaches.
func (h *w3Harness) cutFor(d time.Duration) {
	h.cutLink()
	time.Sleep(d)
	h.linkUp()
}

// cutLink ends the mount's stream and refuses every mount operation until linkUp, as a sandbox out
// of reach does.
func (h *w3Harness) cutLink() {
	h.mu.Lock()
	h.down = true
	ws, uc := h.activeWS, h.activeUnix
	h.mu.Unlock()
	if ws != nil {
		_ = ws.CloseNow()
	}
	if uc != nil {
		_ = uc.Close()
	}
}

func (h *w3Harness) linkUp() {
	h.mu.Lock()
	h.down = false
	h.mu.Unlock()
}

// expireDaemon runs the daemon's L out now, as 60 s without the runner would, and waits for it to
// leave its list and exit.
func (h *w3Harness) expireDaemon() {
	h.mu.Lock()
	cmd, exited := h.daemon, h.exited
	h.mu.Unlock()
	_ = cmd.Process.Signal(syscall.SIGUSR1)
	select {
	case <-exited:
	case <-time.After(15 * time.Second):
		h.failed("the daemon did not exit once its L ran out")
	}
}

// killDaemon kills the daemon as an OOM or a crash would, before it can leave its list, and waits
// for it to be gone.
func (h *w3Harness) killDaemon() {
	h.mu.Lock()
	cmd, exited := h.daemon, h.exited
	h.mu.Unlock()
	_ = cmd.Process.Kill()
	select {
	case <-exited:
	case <-time.After(15 * time.Second):
		h.failed("the daemon did not die on SIGKILL")
	}
}

// readLost reads the list of the mount id's daemon with ctl's own code (sandbox-init's readLostList,
// run as TestW3LinkCutLost): the final list the daemon left or, once it is gone, its ledger's.
func (h *w3Harness) readLost(id string) ([]mountfs.UnappliedEntry, bool) {
	h.mu.Lock()
	current, exited := h.mountID, h.exited
	h.mu.Unlock()
	if id == "" {
		id = current
	}
	running := "0"
	if id == current && exited != nil {
		select {
		case <-exited:
		default:
			running = "1"
		}
	}
	cmd := exec.Command(h.daemonBin, "-test.run", "^TestW3LinkCutLost$")
	cmd.Env = append(os.Environ(), "ORBIT_W3_LINKCUT_RECORDS="+h.records, "ORBIT_W3_LINKCUT_ID="+id, "ORBIT_W3_LINKCUT_RUNNING="+running)
	out, err := cmd.Output()
	_, line, found := strings.Cut(string(out), "W3LOST ")
	line, _, _ = strings.Cut(line, "\n")
	var r struct {
		Known     bool                     `json:"known"`
		Unapplied []mountfs.UnappliedEntry `json:"unapplied"`
	}
	if err != nil || !found || json.Unmarshal([]byte(line), &r) != nil {
		h.failed(fmt.Sprintf("ctl could not read the list: %v, %q", err, out))
		return nil, false
	}
	return r.Unapplied, r.Known
}

// lostEnd is ctl's `end` control for a daemon that is over, with its list when it left one.
func (h *w3Harness) lostEnd(id, message string) map[string]any {
	end := map[string]any{"type": "end", "reason": "lost", "message": message}
	if unapplied, known := h.readLost(id); known {
		end["unapplied"] = unapplied
	}
	return end
}

// row is the sandbox as GET /runner/sandboxes lists it, with mountID's mount running.
func (h *w3Harness) row(mountID string) {
	var mount any
	if mountID != "" {
		mount = map[string]string{"mountId": mountID, "state": "RUNNING"}
	}
	body, _ := json.Marshal([]map[string]any{{"id": testSandbox, "state": "RUNNING", "mount": mount}})
	h.srv.mu.Lock()
	h.srv.list = string(body)
	h.srv.mu.Unlock()
}

func (h *w3Harness) handleRelay(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	op, id := q.Get("op"), q.Get("id")
	h.mu.Lock()
	down := h.down
	h.mu.Unlock()
	if down && op != "run" {
		relayRefuse(w, http.StatusServiceUnavailable, "SANDBOX_UNREACHABLE", "The link to the sandbox is cut.")
		return
	}
	conn, err := websocket.Accept(w, r, nil)
	if err != nil {
		return
	}
	defer conn.CloseNow()
	conn.SetReadLimit(mountfs.MaxFragmentData + 2)

	var daemon net.Conn
	switch op {
	case "run":
		h.serveRun(conn)
		return
	case "unmount":
		h.serveUnmount(conn, id)
		return
	case "mount":
		if daemon = h.startDaemon(conn, id); daemon == nil {
			return
		}
	case "mount-attach":
		h.mu.Lock()
		exited := h.exited
		h.mu.Unlock()
		select {
		case <-exited:
			relayControl(conn, h.lostEnd(id, "The mount is gone."))
			_ = conn.Close(websocket.StatusNormalClosure, "lost")
			return
		default:
		}
		if daemon, err = net.DialTimeout("unix", h.reattachSock, 2*time.Second); err != nil {
			relayControl(conn, h.lostEnd(id, "The mount is gone."))
			_ = conn.Close(websocket.StatusNormalClosure, "lost")
			return
		}
		h.reattaches.Add(1)
	default:
		return
	}
	h.relay(conn, daemon)
}

// serveRun runs the command in the sandbox: here, the workload against the FUSE mount.
func (h *w3Harness) serveRun(conn *websocket.Conn) {
	go func() {
		for {
			if _, _, err := conn.Read(context.Background()); err != nil {
				return
			}
		}
	}()
	relayControl(conn, map[string]any{"type": "started", "id": "w3-command", "offset": 0})
	// The apiserver pings every 30 s, so a command that runs long is not taken for a lost connection.
	pinging := make(chan struct{})
	go func() {
		t := time.NewTicker(20 * time.Second)
		defer t.Stop()
		for {
			select {
			case <-pinging:
				return
			case <-t.C:
				ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
				_ = conn.Ping(ctx)
				cancel()
			}
		}
	}()
	h.mu.Lock()
	run := h.workload
	h.mu.Unlock()
	stdout, code := run(h.point)
	close(pinging)
	h.mu.Lock() // what the command wrote is the test's to read once it has exited
	h.mu.Unlock()
	if stdout != "" {
		relaySend(conn, sandboxKindStdout, stdout)
	}
	relayControl(conn, map[string]any{"type": "exit", "code": code})
	_ = conn.Close(websocket.StatusNormalClosure, "")
}

// serveUnmount is ctl unmount: stop the daemon, then hand over the list it left.
func (h *w3Harness) serveUnmount(conn *websocket.Conn, id string) {
	h.mu.Lock()
	cmd, exited := h.daemon, h.exited
	h.mu.Unlock()
	if cmd != nil {
		select {
		case <-exited:
		default:
			_ = cmd.Process.Signal(syscall.SIGTERM)
			select {
			case <-exited:
			case <-time.After(7 * time.Second):
				_ = cmd.Process.Kill()
				<-exited
			}
		}
	}
	msg := map[string]any{"type": "unmounted", "id": id}
	if unapplied, known := h.readLost(id); known {
		msg["unapplied"] = unapplied
	}
	h.row("")
	relayControl(conn, msg)
	_ = conn.Close(websocket.StatusNormalClosure, "unmounted")
}

// startDaemon is ctl mount: start the daemon on the mount point and say `mounted` once its tree is in.
func (h *w3Harness) startDaemon(conn *websocket.Conn, id string) net.Conn {
	_ = os.Remove(h.readyPath)
	// A killed daemon leaves its FUSE mount behind, as ctl start finds it: detached first.
	_ = syscall.Unmount(h.point, syscall.MNT_DETACH)
	ln, err := net.Listen("unix", h.initSock)
	if err != nil {
		relayControl(conn, map[string]any{"type": "error", "message": err.Error()})
		return nil
	}
	defer ln.Close()
	cmd := exec.Command(h.daemonBin, "-test.run", "^TestW3LinkCutDaemon$", "-test.timeout", "0")
	cmd.Env = append(os.Environ(),
		"ORBIT_W3_LINKCUT_SOCK="+h.initSock,
		"ORBIT_W3_LINKCUT_REATTACH="+h.reattachSock,
		"ORBIT_W3_LINKCUT_POINT="+h.point,
		"ORBIT_W3_LINKCUT_ID="+id,
		"ORBIT_W3_LINKCUT_RECORDS="+h.records,
		"ORBIT_W3_LINKCUT_READY="+h.readyPath,
		// The relay's rate and round trip, as in the lab.
		"ORBIT_W3_LINKCUT_RATE_MBPS="+cmp.Or(h.rateMBps, "25"),
		"ORBIT_W3_LINKCUT_RTT_MS=12",
	)
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	if err := cmd.Start(); err != nil {
		relayControl(conn, map[string]any{"type": "error", "message": err.Error()})
		return nil
	}
	exited := make(chan struct{})
	go func() { _ = cmd.Wait(); close(exited) }()
	h.mu.Lock()
	h.daemon, h.exited, h.mountID = cmd, exited, id
	h.mu.Unlock()
	accepted := make(chan net.Conn, 1)
	go func() {
		if c, err := ln.Accept(); err == nil {
			accepted <- c
		}
	}()
	var daemon net.Conn
	select {
	case daemon = <-accepted:
	case <-time.After(10 * time.Second):
		relayControl(conn, map[string]any{"type": "error", "message": "the daemon did not connect: " + stderr.String()})
		return nil
	}
	h.row(id)
	go func() {
		// As ctl does: `mounted` once the tree is in, or after 30 s without it.
		for i := 0; i < 1200; i++ {
			if _, err := os.Stat(h.readyPath); err == nil || i == 1199 {
				relayControl(conn, map[string]any{"type": "mounted", "id": id, "mode": mountRW,
					"features": []string{mountfs.FeatureMkdirGeneration, mountfs.FeatureWriteBehind}})
				return
			}
			time.Sleep(25 * time.Millisecond)
		}
	}()
	return daemon
}

// relay carries the stream both ways, as ctl and the apiserver do: kind-4 fragments on the runner's
// side, whole length-prefixed messages on the daemon's. After the daemon's END comes ctl's `end`,
// with the list the daemon left.
func (h *w3Harness) relay(conn *websocket.Conn, daemon net.Conn) {
	h.mu.Lock()
	h.activeWS, h.activeUnix = conn, daemon
	h.mu.Unlock()
	defer daemon.Close()
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	done := make(chan struct{}, 2)
	go func() {
		defer func() { done <- struct{}{} }()
		var whole []byte
		for {
			typ, p, err := conn.Read(ctx)
			if err != nil {
				return
			}
			if typ != websocket.MessageBinary || len(p) < 2 || p[0] != sandboxKindMount {
				continue
			}
			whole = append(whole, p[2:]...)
			if p[1]&1 != 0 {
				continue
			}
			var hdr [4]byte
			binary.BigEndian.PutUint32(hdr[:], uint32(len(whole)))
			if _, err := daemon.Write(append(hdr[:], whole...)); err != nil {
				return
			}
			whole = whole[:0]
		}
	}()
	go func() {
		defer func() { done <- struct{}{} }()
		for {
			var hdr [4]byte
			if _, err := io.ReadFull(daemon, hdr[:]); err != nil {
				return
			}
			wire := make([]byte, binary.BigEndian.Uint32(hdr[:]))
			if _, err := io.ReadFull(daemon, wire); err != nil {
				return
			}
			for _, f := range mountfs.SplitMessage(wire) {
				if err := conn.Write(ctx, websocket.MessageBinary, append([]byte{sandboxKindMount}, f...)); err != nil {
					return
				}
			}
			if len(wire) > 0 && wire[0] == mountfs.MsgTypeEnd {
				h.mu.Lock()
				id := h.mountID
				h.mu.Unlock()
				relayControl(conn, h.lostEnd(id, "The mount ended."))
				_ = conn.Close(websocket.StatusNormalClosure, "ended")
				return
			}
		}
	}()
	<-done
}
