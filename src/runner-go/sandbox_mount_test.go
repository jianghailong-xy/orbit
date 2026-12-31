package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/coder/websocket"
	"orbit/mountfs"
)

func TestMountRetry(t *testing.T) {
	for _, status := range []int{403, 404, 409, 408, 429, 500, 503, 599} {
		t.Run(fmt.Sprint(status), func(t *testing.T) {
			var clock testClock
			var attempts []time.Duration
			start := clock.Now()
			refusal := &sandboxDialError{status: status}
			err := retryMount(t.Context(), clock.Now, func(_ context.Context, delay time.Duration) error {
				clock.Sleep(delay)
				return nil
			}, func(d time.Duration) time.Duration { return d }, func(ctx context.Context) error {
				attempts = append(attempts, clock.Now().Sub(start))
				if _, ok := ctx.Deadline(); !ok {
					t.Fatal("unbounded upgrade/handshake")
				}
				return refusal
			})
			if status == 403 || status == 404 || status == 409 {
				if !errors.Is(err, refusal) || !slices.Equal(attempts, []time.Duration{0}) {
					t.Fatalf("terminal status: %v, attempts %v", err, attempts)
				}
				return
			}
			var timeout *mountEnd
			if !errors.As(err, &timeout) || timeout.reason != "timeout" || clock.Now().Sub(start) != 60*time.Second {
				t.Fatalf("reattach limit: %v, elapsed %v", err, clock.Now().Sub(start))
			}
			want := []time.Duration{0, 100 * time.Millisecond, 300 * time.Millisecond, 700 * time.Millisecond, 1500 * time.Millisecond}
			if len(attempts) < len(want) || !slices.Equal(attempts[:len(want)], want) {
				t.Fatal(attempts)
			}
			for i := len(want); i < len(attempts); i++ {
				if attempts[i]-attempts[i-1] != time.Second || attempts[i] >= 60*time.Second {
					t.Fatal(attempts)
				}
			}
		})
	}
}

func TestMountModeGate(t *testing.T) {
	modes := map[string]bool{"": true, "auto": true, "acceptEdits": true, "bypassPermissions": true, "plan": false, "default": false, "dontAsk": false, "future": false}
	for orbitMode, a := range modes {
		for engineMode, b := range modes {
			job := ClaimedSession{liveMode: new(sessionLiveMode)}
			report := map[string]any{"type": "system", "subtype": "status", "permissionMode": engineMode}
			claudeNoteEngineMode(&job, report)
			job.notePermissionMode(orbitMode)
			for range 2 {
				if got := job.liveMode.mountRefusal() == ""; got != (a && b) {
					t.Fatalf("Orbit %q engine %q admitted %v", orbitMode, engineMode, got)
				}
				claudeNoteEngineMode(&job, report)
			}
		}
	}
	if new(sessionLiveMode).mountRefusal() == "" || (*sessionLiveMode)(nil).mountRefusal() == "" {
		t.Fatal("missing permission source admitted a write")
	}
}

// mountTestPeer is the daemon end of the real WebSocket transport. Its tree is
// acknowledged before the relay announces mounted, just as ctl does.
type mountTestPeer struct {
	conn    *websocket.Conn
	direct  net.Conn // the direct path's connection (plan §6.13) when the peer is on it, and conn is nil
	id      string
	open    mountfs.OpenBody
	replies chan *mountfs.Message
	reports chan mountReport
	mu      sync.Mutex
	onDrain func(p *mountTestPeer, id uint64)
}

func (p *mountTestPeer) send(m *mountfs.Message) error {
	wire, err := mountfs.EncodeMessage(m)
	if err != nil {
		return err
	}
	if p.direct != nil {
		_, err := p.direct.Write(append(binary.BigEndian.AppendUint32(nil, uint32(len(wire))), wire...))
		return err
	}
	for _, f := range mountfs.SplitMessage(wire) {
		if err := p.conn.Write(context.Background(), websocket.MessageBinary, append([]byte{sandboxKindMount}, f...)); err != nil {
			return err
		}
	}
	return nil
}
func (p *mountTestPeer) read() (*mountfs.Message, error) {
	if p.direct != nil {
		var n [4]byte
		if _, err := io.ReadFull(p.direct, n[:]); err != nil {
			return nil, err
		}
		wire := make([]byte, binary.BigEndian.Uint32(n[:]))
		if _, err := io.ReadFull(p.direct, wire); err != nil {
			return nil, err
		}
		return mountfs.DecodeMessage(wire)
	}
	var fragments [][]byte
	for {
		_, f, err := p.conn.Read(context.Background())
		if err != nil {
			return nil, err
		}
		if len(f) > 0 && f[0] == sandboxKindControl {
			var report mountReport
			if json.Unmarshal(f[1:], &report) == nil && report.Type == "mount-report" && p.reports != nil {
				select {
				case p.reports <- report:
				default:
				}
			}
			continue
		}
		if len(f) < 2 || f[0] != sandboxKindMount {
			return nil, errors.New("expected kind 4 fragment")
		}
		fragments = append(fragments, f[1:])
		if f[1] == 0 {
			wire, err := mountfs.JoinFragments(fragments)
			if err != nil {
				return nil, err
			}
			return mountfs.DecodeMessage(wire)
		}
	}
}
func (p *mountTestPeer) reply(t *testing.T, req *mountfs.Message) *mountfs.ReplyBody {
	t.Helper()
	if err := p.send(req); err != nil {
		t.Fatal(err)
	}
	select {
	case m := <-p.replies:
		if m.ID != req.ID || m.Op != req.Op {
			t.Fatalf("wrong reply %+v", m)
		}
		return m.Body.(*mountfs.ReplyBody)
	case <-time.After(5 * time.Second):
		t.Fatal("timeout waiting for reply")
	}
	return nil
}

// serve answers the runner's barriers and collects its replies until the stream is gone.
func (p *mountTestPeer) serve() {
	for {
		m, err := p.read()
		if err != nil {
			return
		}
		switch m.Type {
		case mountfs.MsgTypeBarrier:
			if err := p.send(m); err != nil {
				return
			}
		case mountfs.MsgTypeDrain:
			if m.ID == 0 {
				continue
			}
			p.mu.Lock()
			fn := p.onDrain
			p.mu.Unlock()
			if fn != nil {
				fn(p, m.ID)
				continue
			}
			if err := p.send(&mountfs.Message{Type: mountfs.MsgTypeDrain, ID: m.ID, Body: &struct{}{}}); err != nil {
				return
			}
		case mountfs.MsgTypeReply:
			p.replies <- m
		case mountfs.MsgTypeEnd:
			return
		}
	}
}

type mountTestRelay struct {
	*fakeRelay
	accepted            chan *mountTestPeer
	mu                  sync.Mutex
	last                *mountTestPeer
	attachRefusals      []int
	deadID              string
	setupFailures       int
	setupFailureMessage string
	refusedID           string
	replacedOnRefusal   bool
	dropBeforeMounted   int  // op=mount relays lost after the tree loads and before `mounted`
	dropAttaches        bool // accept every op=mount-attach upgrade and close it at once
	attachDrops         int
	direct              *mountDirectDouble // offers and grants the direct path (plan §6.13) when set
	writeBehind         bool               // announce FeatureWriteBehind in mounted and attached
	onDrain             func(p *mountTestPeer, id uint64)
	unappliedOnEnd      []mountfs.UnappliedEntry
	sandboxID           string
	sandboxState        string // the sandbox's state in GET /runner/sandboxes; "" reads as RUNNING
	rowMount            any    // the sandbox's mount in that list, kept so a state change leaves it as it is
}

func newMountTestRelay(t *testing.T) *mountTestRelay {
	f := &mountTestRelay{accepted: make(chan *mountTestPeer, 16), sandboxID: testSandbox}
	f.fakeRelay = newFakeRelay(t, func(n int, w http.ResponseWriter, r *http.Request) { f.handleMount(t, w, r) })
	f.row("", "")
	return f
}

const testSandbox = "sbx-mount"

func (f *mountTestRelay) row(id, state string) {
	var view any
	if id != "" {
		view = map[string]string{"mountId": id, "state": state}
	}
	f.fakeRelay.mu.Lock()
	f.rowMount = view
	f.writeListLocked()
	f.fakeRelay.mu.Unlock()
}

// sandbox sets the sandbox's own state in the list, as the server moves it (QUEUED, then RUNNING).
func (f *mountTestRelay) sandbox(state string) {
	f.fakeRelay.mu.Lock()
	f.sandboxState = state
	f.writeListLocked()
	f.fakeRelay.mu.Unlock()
}

func (f *mountTestRelay) writeListLocked() {
	state := f.sandboxState
	if state == "" {
		state = "RUNNING"
	}
	body, _ := json.Marshal([]map[string]any{{"id": f.sandboxID, "state": state, "mount": f.rowMount}})
	f.list = string(body)
}
func (f *mountTestRelay) handleMount(t *testing.T, w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	op, id := q.Get("op"), q.Get("id")
	f.mu.Lock()
	prev := f.last
	dead := op == "mount-attach" && id == f.deadID
	replaced := f.replacedOnRefusal
	failureMessage := f.setupFailureMessage
	refuse := op == "mount" && f.setupFailures > 0
	if refuse {
		f.setupFailures--
		f.refusedID = id
	}
	if op == "unmount" && id != "" && id == f.refusedID {
		f.mu.Unlock()
		relayRefuse(w, 404, "SANDBOX_MOUNT_UNKNOWN", "No mount was created.")
		return
	}
	if op == "mount-attach" && len(f.attachRefusals) > 0 {
		status := f.attachRefusals[0]
		f.attachRefusals = f.attachRefusals[1:]
		f.mu.Unlock()
		relayRefuse(w, status, "TEST", "temporary refusal")
		return
	}
	dropAttach := op == "mount-attach" && f.dropAttaches
	if dropAttach {
		f.attachDrops++
	}
	f.mu.Unlock()
	conn := relayAccept(t, w, r)
	if conn == nil {
		return
	}
	defer conn.CloseNow()
	if dropAttach {
		return
	}
	p := &mountTestPeer{conn: conn, id: id, replies: make(chan *mountfs.Message, 8), reports: make(chan mountReport, 32), onDrain: f.onDrain}
	switch op {
	case "unmount":
		if id != "" && prev != nil && id != prev.id {
			t.Errorf("unmounted %s while holding %s", id, prev.id)
		}
		f.mu.Lock()
		unapplied := slices.Clone(f.unappliedOnEnd)
		f.mu.Unlock()
		f.row("", "")
		msg := map[string]any{"type": "unmounted", "id": id}
		if len(unapplied) > 0 {
			msg["unapplied"] = unapplied
		}
		relayControl(conn, msg)
		return
	case "run":
		relayControl(conn, map[string]any{"type": "started", "id": "cmd", "offset": 0})
		relayControl(conn, map[string]any{"type": "exit", "code": 0})
		// Close as the relay does, 1000 after the exit. The deferred CloseNow alone resets the connection
		// while the client's stdin end is still unread here, and Windows then drops the exit the client has
		// not read yet: the client sees a lost command and reattaches with op=attach.
		_ = conn.Close(websocket.StatusNormalClosure, "")
		return
	case "mount-direct":
		f.direct.grant(t, conn)
		return
	case "mount", "mount-attach":
	default:
		t.Errorf("unexpected op %s", op)
		return
	}
	features := []string{mountfs.FeatureMkdirGeneration}
	if f.writeBehind {
		features = append(features, mountfs.FeatureWriteBehind)
	}
	m, err := p.read()
	if err != nil {
		t.Error(err)
		return
	}
	if dead {
		f.row(id, "LOST")
		relayControl(conn, map[string]any{"type": "end", "reason": "lost", "message": "the mount is gone"})
		return
	}
	if refuse {
		if replaced {
			f.row("other-mount", "RUNNING")
		}
		// A ctl setup refusal is an error frame followed by a normal close.
		if failureMessage == "" {
			failureMessage = "transport endpoint is not connected"
		}
		relayControl(conn, map[string]any{"type": "error", "message": failureMessage})
		_ = conn.Close(websocket.StatusNormalClosure, "mount setup failed")
		return
	}
	if op == "mount" {
		open, ok := m.Body.(*mountfs.OpenBody)
		if !ok {
			t.Errorf("first message %d", m.Type)
			return
		}
		p.open = *open
		now := open.T1 + int64(5*time.Second)
		err = p.send(&mountfs.Message{Type: mountfs.MsgTypeReady, Body: &mountfs.ReadyBody{T2: now, T3: now}})
		if err == nil {
			err = p.send(&mountfs.Message{Type: mountfs.MsgTypeRequest, Op: mountfs.OpTree, ID: 1, Floor: 1, Body: &mountfs.RequestBody{}})
		}
		if err != nil {
			t.Error(err)
			return
		}
		for {
			m, err = p.read()
			if err != nil {
				t.Error(err)
				return
			}
			if m.Type == mountfs.MsgTypeReply && m.Op == mountfs.OpTree && m.Flags == 0 {
				if m.Body.(*mountfs.ReplyBody).Errno != 0 {
					t.Error("initial tree refused")
					return
				}
				break
			}
		}
		f.mu.Lock()
		drop := f.dropBeforeMounted > 0
		if drop {
			f.dropBeforeMounted--
			f.last = p
		}
		f.mu.Unlock()
		if drop {
			// ctl mount's binds are done and its daemon stays; only the relay is gone.
			f.row(id, "RUNNING")
			_ = conn.Close(websocket.StatusInternalError, "relay lost before mounted")
			return
		}
	} else {
		hello, ok := m.Body.(*mountfs.HelloBody)
		if !ok || prev == nil || id != prev.id || id != hex.EncodeToString(hello.MountID[:]) || m.ID < 2 {
			t.Error("invalid reattach HELLO")
			return
		}
		p.open = prev.open
		// As the supervisor and the apiserver: ctl mount-attach says `attached` before it relays a message.
		relayControl(conn, map[string]any{"type": "attached", "direct": f.direct != nil, "features": features})
		var nonce [32]byte
		rand.Read(nonce[:])
		proof := mountfs.MACDaemonProof(p.open.K[:], hello.MountID[:], m.ID, hello.Nr[:], nonce[:])
		err = p.send(&mountfs.Message{Type: mountfs.MsgTypeProve, ID: m.ID, Floor: 2, Body: &mountfs.ProveBody{Nd: nonce, Macd: proof, NextID: 3}})
		if err != nil {
			t.Error(err)
			return
		}
		accept, err := p.read()
		if err != nil {
			t.Error(err)
			return
		}
		if b, ok := accept.Body.(*mountfs.AcceptBody); !ok || b.Macr != mountfs.MACRunnerProof(p.open.K[:], hello.MountID[:], m.ID, hello.Nr[:], nonce[:]) {
			t.Error("runner did not prove its identity")
			return
		}
	}
	f.row(id, "RUNNING")
	f.mu.Lock()
	f.last = p
	f.mu.Unlock()
	if op == "mount" { // as the supervisor: ctl mount-attach sends no `mounted`
		relayControl(conn, map[string]any{"type": "mounted", "direct": f.direct != nil, "features": features})
	}
	f.accepted <- p
	p.serve()
}
func (f *mountTestRelay) next(t *testing.T) *mountTestPeer {
	t.Helper()
	select {
	case p := <-f.accepted:
		return p
	case <-time.After(6 * time.Second):
		t.Fatal("no mount or reattach")
	}
	return nil
}
func (f *mountTestRelay) service(t *testing.T, wt *Worktree, scratch string) (*bgJobService, func()) {
	t.Helper()
	ctx, cancel := context.WithCancel(t.Context())
	mode := &sessionLiveMode{orbitMode: "auto", orbitKnown: true}
	s := &bgJobService{sessionID: wt.Session, job: &ClaimedSession{SessionID: wt.Session, WT: wt, SandboxEnabled: true, liveMode: mode},
		liveMode: mode, mode: mode.current, mountCtx: ctx, scratchDir: scratch, sessionEnded: make(chan struct{}),
		t: NewTransport(f.srv.URL, "runner-secret"), token: "test-token"}
	stop := sync.OnceFunc(func() { cancel(); s.stopSessionMounts() })
	t.Cleanup(stop)
	return s, stop
}

func TestMountRelayReattach(t *testing.T) {
	if err := mountfs.Supported(); err != nil {
		t.Skip(err)
	}
	f := newMountTestRelay(t)
	configureCLITestRunner(t, f.srv.URL)
	wt := sessionWorktree(t, "sReattach")
	s, _ := f.service(t, wt, t.TempDir())
	m, _ := s.mountSlot(testSandbox)
	r, live, err := m.acquire(mountOptions{Mode: mountRW}, false)
	if err != nil {
		t.Fatal(err)
	}
	p := f.next(t)
	// The server keys by the root's final path: resolved, and on Windows in long names, where a
	// hosted runner's temp directory is under an 8.3 alias (C:\Users\RUNNER~1).
	root, err := filepath.EvalSymlinks(wt.Path)
	if err != nil {
		t.Fatal(err)
	}
	if len(r.Notes) == 0 || p.open.LocalKey != mountfs.LocalKey("runner-1", root) {
		t.Fatal("missing clock note or wrong worktree key", r)
	}
	req := &mountfs.Message{Type: mountfs.MsgTypeRequest, Op: mountfs.OpWrite, ID: 2, Floor: 2, Body: &mountfs.RequestBody{Path: mountfs.Path{"work.txt"}, Append: true, Data: []byte("one\n")}}
	first := p.reply(t, req)
	if first.Errno != 0 {
		t.Fatal(first.Errno)
	}
	// ctl's `mounted` named mkdir-generation, so MKDIR answers with the new directory's id (one round trip).
	made := p.reply(t, &mountfs.Message{Type: mountfs.MsgTypeRequest, Op: mountfs.OpMkdir, ID: 3, Floor: 2, Body: &mountfs.RequestBody{Name: "made", Mode: 0o755}})
	if made.Errno != 0 || made.Gen == nil || made.Gen.ID == (mountfs.FileID{}) {
		t.Fatalf("MKDIR after mkdir-generation: %+v", made)
	}
	f.mu.Lock()
	f.attachRefusals = []int{429, 408, 503}
	f.mu.Unlock()
	_ = p.conn.Close(websocket.StatusServiceRestart, "deploy")
	p = f.next(t)
	if second := p.reply(t, req); second.Errno != 0 || second.GenAfter != first.GenAfter {
		t.Fatal(second)
	}
	_ = p.conn.Close(websocket.StatusInternalError, "lost relay")
	p = f.next(t)
	if second := p.reply(t, req); second.Errno != 0 || second.GenAfter != first.GenAfter {
		t.Fatal(second)
	}
	b, err := os.ReadFile(filepath.Join(wt.Path, "work.txt"))
	if err != nil || strings.Count(string(b), "one\n") != 1 {
		t.Fatalf("%q %v", b, err)
	}
	if !live.server.Barrier(t.Context()) {
		t.Fatal("barrier not acknowledged")
	}
	m.release(live)
	if f.call(f.count()-1).query.Get("op") != "unmount" {
		t.Fatal("last per-call holder did not unmount")
	}
}

func TestMountAutomaticCommit(t *testing.T) {
	t.Setenv("ORBIT_HOME", t.TempDir())
	wt := sessionWorktree(t, "sMountHook")
	hooks := t.TempDir()
	marker := filepath.Join(hooks, "ran")
	if err := os.WriteFile(filepath.Join(hooks, "post-commit"), []byte("#!/bin/sh\necho ran >> \"$ORBIT_TEST_HOOK_MARK\"\n"), 0755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("ORBIT_TEST_HOOK_MARK", marker)
	mustGit(t, wt.Path, "config", "core.hooksPath", hooks)
	if err := commitForFinalize(wt, true); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(marker); err != nil {
		t.Fatal("unmarked hook did not run", err)
	}
	if err := os.Remove(marker); err != nil {
		t.Fatal(err)
	}
	done, err := beginWorktreeMount(wt.Session, wt.Path)
	if err != nil {
		t.Fatal(err)
	}
	write := func(v string) {
		t.Helper()
		if err := os.WriteFile(filepath.Join(wt.Path, "work.txt"), []byte(v), 0644); err != nil {
			t.Fatal(err)
		}
	}
	write("after write")
	if err := commitForFinalize(wt, true); err != nil {
		t.Fatal(err)
	}
	_, mark := worktreeMountMark(wt.Session, wt.Path)
	if _, err := os.Stat(mark); err != nil {
		t.Fatal("active mark lost", err)
	}
	done()
	mountCommitStates.Delete(mark) // a new process has only the durable mark
	write("after restart")
	if sha, err := saveReleasedWork(wt.Session, wt); err != nil || sha == "" {
		t.Fatal(sha, err)
	}
	for _, file := range []string{mark, marker} {
		if _, err := os.Stat(file); !errors.Is(err, os.ErrNotExist) {
			t.Fatal(file, err)
		}
	}
	write("after protected commit")
	if err := commitForFinalize(wt, true); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(marker); err != nil {
		t.Fatal("hook was not restored", err)
	}
}

func TestMountDescriptionsAndInputs(t *testing.T) {
	plan, err := os.ReadFile(filepath.Join("..", "..", "docs", "sandbox-worktree-mount-plan.md"))
	if err != nil {
		t.Fatal(err)
	}
	paragraph := func(start string) string {
		_, rest, ok := strings.Cut(string(plan), start)
		if !ok {
			t.Fatal(start)
		}
		lines := strings.Split(rest, "\n")
		for i, line := range lines[1:] {
			if !strings.HasPrefix(line, "> ") || strings.HasPrefix(line, "> -") {
				lines = lines[:i+1]
				break
			}
		}
		for i, line := range lines {
			lines[i] = strings.TrimPrefix(line, "> ")
		}
		return strings.Join(strings.Fields(strings.ReplaceAll(strings.Join(lines, " "), "\x60", "")), " ")
	}
	exposes := paragraph("> - **What this exposes.** ")
	advice := "Use the mount to read code, " + paragraph("> Use the mount to read code,")
	if exposes != mountDisclosure || advice != mountAdvice {
		t.Fatalf("public copy and the design differ\n%q\n%q", exposes, advice)
	}
	for _, name := range []string{"sandbox_create", "sandbox_wake", "bg_run", "sandbox_mount"} {
		op := operationCatalog().ByTool[name]
		if op == nil {
			t.Fatal(name)
		}
		desc := op.MCP.Description
		if name != "sandbox_mount" {
			prop := op.MCP.InputSchema["properties"].(map[string]any)["mount"].(map[string]any)
			desc = getString(prop, "description")
		}
		if !strings.Contains(desc, exposes+" "+advice) {
			t.Fatal(name, "description")
		}
	}
	var out bytes.Buffer
	if err := cmdSandboxCLI([]string{"mount", "--help"}, nil, &out, io.Discard); err != nil || !strings.Contains(out.String(), exposes+" "+advice) {
		t.Fatal("CLI mount help", err)
	}
	for _, opts := range []map[string]any{{"mount": "yes"}, {"readOnly": "true"}, {"exclude": []string{"!a"}}, {"local": []string{"../elsewhere"}}, {"local": make([]string, 17)}} {
		if _, err := mountArgs(opts); err == nil {
			t.Fatalf("accepted %+v", opts)
		}
	}
}
