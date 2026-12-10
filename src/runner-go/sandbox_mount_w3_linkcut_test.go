//go:build linux

package main

import (
	"bytes"
	"context"
	"crypto/sha256"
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
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"testing"
	"time"

	"github.com/coder/websocket"
	"orbit/mountfs"
)

// TestMountW3LinkCut is the end-to-end automated verification for project criterion
// 2FYV8j7qZ0B9xONU6V9toO (W3 write-behind): it runs the real sandbox-init FUSE daemon on a real
// Linux /dev/fuse mountpoint, talks to the real runner mountfs.Server, mountClient, bgJobService,
// and holdCommandMount/hold.Drain over a cuttable WebSocket relay, and cuts the link mid-command
// during a 5,000-file create and during a 100 MiB write (both transient and permanent cuts).
func TestMountW3LinkCut(t *testing.T) {
	if os.Geteuid() != 0 {
		t.Skip("real /dev/fuse mount requires root")
	}
	if _, err := os.Stat("/dev/fuse"); err != nil {
		t.Skip("/dev/fuse not available:", err)
	}
	daemonBin := buildW3DaemonBinary(t)

	t.Run("5000-files/transient-link-cut", func(t *testing.T) {
		h := startW3Harness(t, daemonBin, 25, 12)
		var notes bytes.Buffer
		hold, err := holdCommandMount(sandboxExecOptions{id: testSandbox}, &notes)
		if err != nil {
			t.Fatal(err)
		}
		defer hold.Close()

		const totalFiles = 5000
		dir := filepath.Join(h.point, "batch5k")
		if err := os.Mkdir(dir, 0o755); err != nil {
			t.Fatal(err)
		}
		var cutDone atomic.Bool
		for i := 0; i < totalFiles; i++ {
			name := fmt.Sprintf("f%04d.txt", i)
			body := w3FilePayload(i)
			if err := os.WriteFile(filepath.Join(dir, name), body, 0o644); err != nil {
				t.Fatalf("create %s: %v", name, err)
			}
			if i == 1500 && !cutDone.Swap(true) {
				h.cutTransient(250 * time.Millisecond)
			}
		}

		lost, err := hold.Drain(&notes)
		if err != nil {
			t.Fatal(err)
		}
		if lost || notes.Len() != 0 {
			t.Fatalf("expected clean drain after transient cut, lost=%v notes=%q", lost, notes.String())
		}
		if h.reattaches.Load() == 0 {
			t.Fatal("expected at least one reattach after link cut")
		}
		for i := 0; i < totalFiles; i++ {
			name := fmt.Sprintf("f%04d.txt", i)
			got, err := os.ReadFile(filepath.Join(h.wt.Path, "batch5k", name))
			if err != nil {
				t.Fatalf("runner missing %s: %v", name, err)
			}
			if !bytes.Equal(got, w3FilePayload(i)) {
				t.Fatalf("runner content mismatch on %s", name)
			}
		}
		t.Logf("5000-files transient cut: all %d files verified on runner after %d reattach(es)", totalFiles, h.reattaches.Load())
	})

	t.Run("5000-files/permanent-link-cut", func(t *testing.T) {
		h := startW3Harness(t, daemonBin, 25, 12)
		var notes bytes.Buffer
		hold, err := holdCommandMount(sandboxExecOptions{id: testSandbox}, &notes)
		if err != nil {
			t.Fatal(err)
		}
		defer hold.Close()

		const totalFiles = 5000
		dir := filepath.Join(h.point, "batch5kperm")
		if err := os.Mkdir(dir, 0o755); err != nil {
			t.Fatal(err)
		}
		// Ensure directory exists on runner before starting the file burst so early files apply.
		if f, err := os.Open(dir); err == nil {
			_ = f.Sync()
			f.Close()
		}

		reportedDone := make([]int, 0, totalFiles)
		var cutDone atomic.Bool
		for i := 0; i < totalFiles; i++ {
			name := fmt.Sprintf("f%04d.txt", i)
			err := os.WriteFile(filepath.Join(dir, name), w3FilePayload(i), 0o644)
			if err == nil {
				reportedDone = append(reportedDone, i)
			}
			if i == 800 && !cutDone.Swap(true) {
				// Permanently cut the link while hundreds of ops are buffered in the journal.
				go h.cutPermanent(150 * time.Millisecond)
			}
			if err != nil {
				break
			}
		}

		lost, err := hold.Drain(&notes)
		if err != nil {
			t.Fatal(err)
		}
		resultText := notes.String()
		if !lost {
			t.Fatalf("expected lost=true after permanent cut mid-5000-files, reportedDone=%d notes=%q", len(reportedDone), resultText)
		}

		onRunner, namedLost := 0, 0
		for _, i := range reportedDone {
			rel := fmt.Sprintf("batch5kperm/f%04d.txt", i)
			got, err := os.ReadFile(filepath.Join(h.wt.Path, rel))
			if err == nil && bytes.Equal(got, w3FilePayload(i)) {
				onRunner++
				continue
			}
			if strings.Contains(resultText, rel) {
				namedLost++
				continue
			}
			t.Fatalf("VIOLATION: %s was reported done by command, is NOT on runner (%v), and is NOT named in command result (%q)", rel, err, resultText)
		}
		if onRunner == 0 || namedLost == 0 {
			t.Fatalf("expected both applied and lost files across mid-command cut; onRunner=%d namedLost=%d reportedDone=%d", onRunner, namedLost, len(reportedDone))
		}
		t.Logf("5000-files permanent cut: reportedDone=%d, verifiedOnRunner=%d, namedAsLost=%d, unaccounted=0", len(reportedDone), onRunner, namedLost)
	})

	t.Run("100MiB-write/transient-link-cut", func(t *testing.T) {
		h := startW3Harness(t, daemonBin, 25, 12)
		var notes bytes.Buffer
		hold, err := holdCommandMount(sandboxExecOptions{id: testSandbox}, &notes)
		if err != nil {
			t.Fatal(err)
		}
		defer hold.Close()

		const totalMiB = 100
		f, err := os.OpenFile(filepath.Join(h.point, "big100m.bin"), os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o644)
		if err != nil {
			t.Fatal(err)
		}
		wantHash := sha256.New()
		chunk := make([]byte, 1<<20)
		for m := 0; m < totalMiB; m++ {
			fillMiBChunk(chunk, m)
			if _, err := f.Write(chunk); err != nil {
				f.Close()
				t.Fatalf("write MiB %d: %v", m, err)
			}
			wantHash.Write(chunk)
			if m == 30 {
				h.cutTransient(250 * time.Millisecond)
			}
		}
		if err := f.Sync(); err != nil {
			f.Close()
			t.Fatalf("fsync: %v", err)
		}
		if err := f.Close(); err != nil {
			t.Fatalf("close: %v", err)
		}

		lost, err := hold.Drain(&notes)
		if err != nil {
			t.Fatal(err)
		}
		if lost || notes.Len() != 0 {
			t.Fatalf("expected clean drain after 100 MiB transient cut, lost=%v notes=%q", lost, notes.String())
		}
		if h.reattaches.Load() == 0 {
			t.Fatal("expected at least one reattach during 100 MiB write")
		}
		gotHash, gotSize := fileSHA256(t, filepath.Join(h.wt.Path, "big100m.bin"))
		if gotSize != totalMiB<<20 || gotHash != fmt.Sprintf("%x", wantHash.Sum(nil)) {
			t.Fatalf("runner big100m.bin size=%d hash=%s, want size=%d hash=%x", gotSize, gotHash, totalMiB<<20, wantHash.Sum(nil))
		}
		t.Logf("100MiB transient cut: verified exact 100 MiB SHA-256 on runner after %d reattach(es)", h.reattaches.Load())
	})

	t.Run("100MiB-write/permanent-link-cut", func(t *testing.T) {
		h := startW3Harness(t, daemonBin, 25, 12)
		var notes bytes.Buffer
		hold, err := holdCommandMount(sandboxExecOptions{id: testSandbox}, &notes)
		if err != nil {
			t.Fatal(err)
		}
		defer hold.Close()

		const totalMiB = 100
		f, err := os.OpenFile(filepath.Join(h.point, "big100m-cut.bin"), os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o644)
		if err != nil {
			t.Fatal(err)
		}
		wantHash := sha256.New()
		chunk := make([]byte, 1<<20)
		reportedMiB := 0
		var cutStarted atomic.Bool
		for m := 0; m < totalMiB; m++ {
			fillMiBChunk(chunk, m)
			if m >= 20 && !cutStarted.Load() {
				// Let some MiBs reach the runner before cutting so the cut splits applied vs buffered writes.
				if st, serr := os.Stat(filepath.Join(h.wt.Path, "big100m-cut.bin")); serr == nil && st.Size() >= 10<<20 {
					if !cutStarted.Swap(true) {
						go h.cutPermanent(150 * time.Millisecond)
					}
				} else if m == 70 && !cutStarted.Swap(true) {
					go h.cutPermanent(150 * time.Millisecond)
				}
			}
			_, werr := f.Write(chunk)
			if werr != nil {
				break
			}
			wantHash.Write(chunk)
			reportedMiB++
		}
		_ = f.Close()

		lost, err := hold.Drain(&notes)
		if err != nil {
			t.Fatal(err)
		}
		resultText := notes.String()
		gotHash, gotSize := fileSHA256OrZero(filepath.Join(h.wt.Path, "big100m-cut.bin"))
		wantBytes := int64(reportedMiB) << 20
		if gotSize == wantBytes && gotHash == fmt.Sprintf("%x", wantHash.Sum(nil)) {
			t.Logf("100MiB permanent cut: all %d reported MiB reached runner before cut", reportedMiB)
			return
		}
		if !lost || !strings.Contains(resultText, "big100m-cut.bin") {
			t.Fatalf("VIOLATION: big100m-cut.bin reported %d MiB, runner has %d bytes, yet lost=%v result=%q", reportedMiB, gotSize, lost, resultText)
		}
		t.Logf("100MiB permanent cut: reported=%d MiB, runner=%d MiB, big100m-cut.bin explicitly named as lost", reportedMiB, gotSize>>20)
	})

	t.Run("runner-refusals-and-append-at-most-once", func(t *testing.T) {
		h := startW3Harness(t, daemonBin, 25, 12)
		var notes bytes.Buffer
		hold, err := holdCommandMount(sandboxExecOptions{id: testSandbox}, &notes)
		if err != nil {
			t.Fatal(err)
		}
		defer hold.Close()

		// Allowed file.
		if err := os.WriteFile(filepath.Join(h.point, "allowed.txt"), []byte("ok\n"), 0o644); err != nil {
			t.Fatal(err)
		}
		// Runner-refused file 1 (.claude): fsync must surface EACCES.
		f1, err := os.OpenFile(filepath.Join(h.point, ".claude"), os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o644)
		if err != nil {
			t.Fatalf("expected optimistic create before runner refusal, got %v", err)
		}
		_, _ = f1.Write([]byte("blocked"))
		syncErr := f1.Sync()
		_ = f1.Close()
		if !errors.Is(syncErr, syscall.EACCES) {
			t.Fatalf("expected EACCES at fsync for runner-refused .claude, got %v", syncErr)
		}

		// Runner-refused file 2 (.husky): ignore close error; command result must still name it.
		if f2, err := os.OpenFile(filepath.Join(h.point, ".husky"), os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o644); err == nil {
			_, _ = f2.Write([]byte("blocked2"))
			_ = f2.Close()
		}

		// Pipelined O_APPEND writes across a link cut must apply exactly once.
		af, err := os.OpenFile(filepath.Join(h.point, "append.log"), os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o644)
		if err != nil {
			t.Fatal(err)
		}
		var wantLog strings.Builder
		for i := 0; i < 200; i++ {
			line := fmt.Sprintf("line-%04d\n", i)
			if _, err := af.Write([]byte(line)); err != nil {
				t.Fatal(err)
			}
			wantLog.WriteString(line)
			if i == 80 {
				h.cutTransient(150 * time.Millisecond)
			}
		}
		if err := af.Close(); err != nil {
			t.Fatal(err)
		}

		lost, err := hold.Drain(&notes)
		if err != nil {
			t.Fatal(err)
		}
		if lost {
			t.Fatalf("unexpected lost=true: %q", notes.String())
		}
		res := notes.String()
		if !strings.Contains(res, "refused:") || !strings.Contains(res, ".claude") || !strings.Contains(res, ".husky") {
			t.Fatalf("expected both refused files in command result, got %q", res)
		}
		if got, err := os.ReadFile(filepath.Join(h.wt.Path, "allowed.txt")); err != nil || string(got) != "ok\n" {
			t.Fatalf("allowed.txt = %q, err=%v", got, err)
		}
		if _, err := os.Stat(filepath.Join(h.wt.Path, ".claude")); !errors.Is(err, os.ErrNotExist) {
			t.Fatalf(".claude unexpectedly exists on runner: %v", err)
		}
		if got, err := os.ReadFile(filepath.Join(h.wt.Path, "append.log")); err != nil || string(got) != wantLog.String() {
			t.Fatalf("append.log mismatch (len %d vs want %d): at-most-once broken", len(got), wantLog.Len())
		}
	})
}

func w3FilePayload(i int) []byte {
	var b bytes.Buffer
	header := fmt.Sprintf("file-%04d:", i)
	b.WriteString(header)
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

func fileSHA256(t *testing.T, path string) (string, int64) {
	t.Helper()
	h, n := fileSHA256OrZero(path)
	if h == "" {
		t.Fatalf("could not read %s", path)
	}
	return h, n
}

func fileSHA256OrZero(path string) (string, int64) {
	f, err := os.Open(path)
	if err != nil {
		return "", 0
	}
	defer f.Close()
	h := sha256.New()
	n, err := io.Copy(h, f)
	if err != nil {
		return "", 0
	}
	return fmt.Sprintf("%x", h.Sum(nil)), n
}

func buildW3DaemonBinary(t *testing.T) string {
	t.Helper()
	bin := filepath.Join(t.TempDir(), "sandbox-init.test")
	cmd := exec.Command("go", "test", "-c", "-o", bin, ".")
	cmd.Dir = filepath.Join("..", "sandbox-init")
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("build sandbox-init test binary: %v\n%s", err, out)
	}
	return bin
}

type w3Harness struct {
	t            *testing.T
	wt           *Worktree
	point        string
	lostPath     string
	reattachSock string
	daemon       *exec.Cmd
	srv          *fakeRelay
	svc          *bgJobService
	mu           sync.Mutex
	activeWS     *websocket.Conn
	activeUnix   net.Conn
	blockAttach  bool
	reattaches   atomic.Int32
}

func startW3Harness(t *testing.T, daemonBin string, rateMBps, rttMs float64) *w3Harness {
	t.Helper()
	// Keep worktree and sockets on /dev/shm when available so disk floor (>4 GiB / 5%) never trips.
	baseDir := t.TempDir()
	if st, err := os.Stat("/dev/shm"); err == nil && st.IsDir() {
		d, err := os.MkdirTemp("/dev/shm", "w3lc-*")
		if err == nil {
			baseDir = d
			t.Cleanup(func() { _ = os.RemoveAll(d) })
		}
	}
	wtDir := filepath.Join(baseDir, "wt")
	if err := os.MkdirAll(wtDir, 0o755); err != nil {
		t.Fatal(err)
	}
	point := filepath.Join(baseDir, "mnt")
	if err := os.MkdirAll(point, 0o755); err != nil {
		t.Fatal(err)
	}
	initSock := filepath.Join(baseDir, "init.sock")
	reattachSock := filepath.Join(baseDir, "reattach.sock")
	lostPath := filepath.Join(baseDir, "lost.json")
	readyPath := filepath.Join(baseDir, "ready")

	h := &w3Harness{
		t:            t,
		wt:           &Worktree{Path: wtDir, Session: "sW3LC"},
		point:        point,
		lostPath:     lostPath,
		reattachSock: reattachSock,
	}

	h.srv = newFakeRelay(t, func(_ int, w http.ResponseWriter, r *http.Request) {
		h.handleRelay(w, r, daemonBin, initSock, readyPath, rateMBps, rttMs)
	})
	configureCLITestRunner(t, h.srv.srv.URL)

	ctx, cancel := context.WithCancel(t.Context())
	mode := &sessionLiveMode{orbitMode: "auto", orbitKnown: true}
	h.svc = &bgJobService{
		sessionID:    h.wt.Session,
		job:          &ClaimedSession{SessionID: h.wt.Session, WT: h.wt, SandboxEnabled: true, liveMode: mode},
		liveMode:     mode,
		mode:         mode.current,
		mountCtx:     ctx,
		scratchDir:   filepath.Join(baseDir, "scratch"),
		sessionEnded: make(chan struct{}),
		t:            NewTransport(h.srv.srv.URL, "runner-secret"),
		token:        "w3-linkcut-token",
	}
	sockDir := filepath.Join(baseDir, "sock")
	if err := os.MkdirAll(sockDir, 0o700); err != nil {
		t.Fatal(err)
	}
	sockPath := filepath.Join(sockDir, "jobs.sock")
	stopSock, err := startBgJobService(ctx, h.svc, sockPath, filepath.Join(sockDir, "token"))
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv(envBgSocket, sockPath)
	t.Setenv(envBgToken, h.svc.token)

	t.Cleanup(func() {
		cancel()
		h.svc.stopSessionMounts()
		stopSock()
		h.mu.Lock()
		cmd := h.daemon
		h.mu.Unlock()
		if cmd != nil && cmd.Process != nil {
			_ = cmd.Process.Signal(syscall.SIGTERM)
			done := make(chan struct{})
			go func() { _ = cmd.Wait(); close(done) }()
			select {
			case <-done:
			case <-time.After(3 * time.Second):
				_ = cmd.Process.Kill()
				<-done
			}
		}
		_ = syscall.Unmount(point, syscall.MNT_DETACH)
	})

	m, err := h.svc.mountSlot(testSandbox)
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := m.acquire(mountOptions{Mode: mountRW}, true); err != nil {
		t.Fatal(err)
	}
	linkWaitFor(t, 5*time.Second, "write-behind enabled on mount", func() bool {
		live := m.serving.Load()
		return live != nil && live.server.WriteBehind()
	})
	return h
}

func (h *w3Harness) cutTransient(downFor time.Duration) {
	h.mu.Lock()
	h.blockAttach = true
	ws, uc := h.activeWS, h.activeUnix
	h.mu.Unlock()
	if ws != nil {
		_ = ws.CloseNow()
	}
	if uc != nil {
		_ = uc.Close()
	}
	time.Sleep(downFor)
	h.mu.Lock()
	h.blockAttach = false
	h.mu.Unlock()
}

func (h *w3Harness) cutPermanent(expireAfter time.Duration) {
	h.mu.Lock()
	h.blockAttach = true
	ws, uc, cmd := h.activeWS, h.activeUnix, h.daemon
	h.mu.Unlock()
	if ws != nil {
		_ = ws.CloseNow()
	}
	if uc != nil {
		_ = uc.Close()
	}
	time.Sleep(expireAfter)
	if cmd != nil && cmd.Process != nil {
		_ = cmd.Process.Signal(syscall.SIGUSR1)
	}
	// Let mount-attach see the dead daemon and read lost.json (as production ctl mount-attach does).
	time.Sleep(150 * time.Millisecond)
	h.mu.Lock()
	h.blockAttach = false
	h.mu.Unlock()
}

// readLost reads the list the daemon left as ctl does (sandbox-init's readLostRecord): only a final
// record is a list, and an empty final one says nothing was lost.
func (h *w3Harness) readLost() ([]mountfs.UnappliedEntry, bool) {
	raw, err := os.ReadFile(h.lostPath)
	if err != nil || len(raw) == 0 {
		return nil, false
	}
	var r struct {
		Final     bool                     `json:"final"`
		Unapplied []mountfs.UnappliedEntry `json:"unapplied"`
	}
	if json.Unmarshal(raw, &r) != nil || !r.Final {
		return nil, false
	}
	if r.Unapplied == nil {
		r.Unapplied = []mountfs.UnappliedEntry{}
	}
	return r.Unapplied, true
}

func (h *w3Harness) handleRelay(w http.ResponseWriter, r *http.Request, daemonBin, initSock, readyPath string, rateMBps, rttMs float64) {
	q := r.URL.Query()
	op, id := q.Get("op"), q.Get("id")

	if op == "mount-attach" {
		h.mu.Lock()
		blocked := h.blockAttach
		h.mu.Unlock()
		if blocked {
			relayRefuse(w, 503, "LINK_CUT", "link cut in test")
			return
		}
	}

	conn, err := websocket.Accept(w, r, nil)
	if err != nil {
		return
	}
	defer conn.CloseNow()
	conn.SetReadLimit(mountfs.MaxFragmentData + 2)

	if op == "unmount" {
		h.mu.Lock()
		cmd := h.daemon
		h.mu.Unlock()
		if cmd != nil && cmd.Process != nil {
			_ = cmd.Process.Signal(syscall.SIGTERM)
			deadline := time.Now().Add(5 * time.Second)
			for time.Now().Before(deadline) {
				if cmd.Process.Signal(syscall.Signal(0)) != nil {
					break
				}
				time.Sleep(25 * time.Millisecond)
			}
		}
		unapplied, known := h.readLost()
		msg := map[string]any{"type": "unmounted", "id": id}
		if known {
			msg["unapplied"] = unapplied
		}
		relayControl(conn, msg)
		_ = conn.Close(websocket.StatusNormalClosure, "unmounted")
		return
	}

	var unixConn net.Conn
	if op == "mount" {
		ln, err := net.Listen("unix", initSock)
		if err != nil {
			relayControl(conn, map[string]any{"type": "error", "message": err.Error()})
			return
		}
		defer ln.Close()
		cmd := exec.Command(daemonBin, "-test.run", "^TestW3LinkCutDaemon$", "-test.timeout", "0")
		cmd.Env = append(os.Environ(),
			"ORBIT_W3_LINKCUT_SOCK="+initSock,
			"ORBIT_W3_LINKCUT_REATTACH="+h.reattachSock,
			"ORBIT_W3_LINKCUT_POINT="+h.point,
			"ORBIT_W3_LINKCUT_ID="+id,
			"ORBIT_W3_LINKCUT_LOST="+h.lostPath,
			"ORBIT_W3_LINKCUT_READY="+readyPath,
			fmt.Sprintf("ORBIT_W3_LINKCUT_RATE_MBPS=%.2f", rateMBps),
			fmt.Sprintf("ORBIT_W3_LINKCUT_RTT_MS=%.2f", rttMs),
		)
		var stderr bytes.Buffer
		cmd.Stderr = &stderr
		if err := cmd.Start(); err != nil {
			relayControl(conn, map[string]any{"type": "error", "message": err.Error()})
			return
		}
		h.mu.Lock()
		h.daemon = cmd
		h.mu.Unlock()
		accepted := make(chan net.Conn, 1)
		go func() {
			c, err := ln.Accept()
			if err == nil {
				accepted <- c
			}
		}()
		select {
		case unixConn = <-accepted:
		case <-time.After(10 * time.Second):
			relayControl(conn, map[string]any{"type": "error", "message": "daemon did not connect: " + stderr.String()})
			return
		}
		go func() {
			for i := 0; i < 400; i++ {
				if _, err := os.Stat(readyPath); err == nil {
					relayControl(conn, map[string]any{
						"type":     "mounted",
						"id":       id,
						"mode":     mountRW,
						"features": []string{mountfs.FeatureMkdirGeneration, mountfs.FeatureWriteBehind},
					})
					return
				}
				time.Sleep(25 * time.Millisecond)
			}
		}()
	} else if op == "mount-attach" {
		uc, err := net.DialTimeout("unix", h.reattachSock, 2*time.Second)
		if err != nil {
			// Daemon is gone: read lost.json and report end with unapplied entries, just like ctl mount-attach!
			unapplied, known := h.readLost()
			msg := map[string]any{"type": "end", "reason": "lost", "message": "the mount is gone"}
			if known {
				msg["unapplied"] = unapplied
			}
			relayControl(conn, msg)
			_ = conn.Close(websocket.StatusNormalClosure, "lost")
			return
		}
		h.reattaches.Add(1)
		unixConn = uc
	} else {
		return
	}

	h.mu.Lock()
	h.activeWS = conn
	h.activeUnix = unixConn
	h.mu.Unlock()
	defer unixConn.Close()

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	// WebSocket (runner fragments) -> daemon unixConn (whole length-prefixed messages)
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
			if _, err := unixConn.Write(hdr[:]); err != nil {
				return
			}
			if _, err := unixConn.Write(whole); err != nil {
				return
			}
			whole = whole[:0]
		}
	}()

	// Daemon unixConn (whole length-prefixed messages) -> WebSocket (runner fragments)
	go func() {
		defer func() { done <- struct{}{} }()
		for {
			var hdr [4]byte
			if _, err := io.ReadFull(unixConn, hdr[:]); err != nil {
				return
			}
			n := binary.BigEndian.Uint32(hdr[:])
			wire := make([]byte, n)
			if _, err := io.ReadFull(unixConn, wire); err != nil {
				return
			}
			for _, f := range mountfs.SplitMessage(wire) {
				if err := conn.Write(ctx, websocket.MessageBinary, append([]byte{sandboxKindMount}, f...)); err != nil {
					return
				}
			}
			if len(wire) > 0 && wire[0] == mountfs.MsgTypeEnd {
				unapplied, known := h.readLost()
				endMsg := map[string]any{"type": "end", "reason": "lost", "message": "the mount ended"}
				if known {
					endMsg["unapplied"] = unapplied
				}
				relayControl(conn, endMsg)
				_ = conn.Close(websocket.StatusNormalClosure, "ended")
				return
			}
		}
	}()

	<-done
	cancel()
	unixConn.Close()
}
