//go:build linux || darwin

package main

import (
	"archive/tar"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/coder/websocket"
)

// The SEEDING step (docs/sandbox-design.md §6, §7.1): what goes in from a checkout, and the whole seed through the exec
// WebSocket into a fake sandbox, a relay that extracts the tars and runs the commands under a directory of its own as
// the sandbox's root.

// seedTestRepo is a checkout with a commit, a sparse checkout leaving docs/big/ out, and one of each change: a
// modified file, a staged new file, an untracked file, an ignored one, a staged and an unstaged deletion, a new
// symlink, and an executable.
func seedTestRepo(t *testing.T) (string, string) {
	t.Helper()
	dir := filepath.Join(t.TempDir(), "checkout")
	git := func(args ...string) string {
		t.Helper()
		cmd := exec.Command("git", args...)
		cmd.Dir = dir
		cmd.Env = append(os.Environ(), "GIT_AUTHOR_NAME=t", "GIT_AUTHOR_EMAIL=t@t", "GIT_COMMITTER_NAME=t", "GIT_COMMITTER_EMAIL=t@t")
		out, err := cmd.CombinedOutput()
		if err != nil {
			t.Fatalf("git %v: %v: %s", args, err, out)
		}
		return strings.TrimSpace(string(out))
	}
	write := func(name, body string, mode os.FileMode) {
		t.Helper()
		p := filepath.Join(dir, filepath.FromSlash(name))
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte(body), mode); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	git("init", "-q", "-b", "feature/seed")
	write("a.txt", "one\n", 0o644)
	write("dir/b.txt", "b\n", 0o644)
	write("run.sh", "#!/bin/sh\necho run\n", 0o755)
	write("gone.txt", "gone\n", 0o644)
	write("docs/big/blob.bin", strings.Repeat("x", 4096), 0o644)
	write(".gitignore", "*.log\n", 0o644)
	git("add", "-A")
	git("commit", "-q", "-m", "first")
	git("sparse-checkout", "set", "--no-cone", "/*", "!/docs/big/")
	head := git("rev-parse", "HEAD")
	write("a.txt", "one\ntwo\n", 0o644)
	write("new.txt", "staged\n", 0o644)
	git("add", "new.txt")
	write("u.txt", "untracked\n", 0o644)
	write("debug.log", "ignored\n", 0o644)
	git("rm", "-q", "dir/b.txt")
	if err := os.Remove(filepath.Join(dir, "gone.txt")); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink("a.txt", filepath.Join(dir, "link")); err != nil {
		t.Fatal(err)
	}
	return dir, head
}

func seedTestGit(t *testing.T, dir string, args ...string) string {
	t.Helper()
	out, err := exec.Command("git", append([]string{"-C", dir}, args...)...).CombinedOutput()
	if err != nil {
		t.Fatalf("git %v: %v: %s", args, err, out)
	}
	return strings.TrimSpace(string(out))
}

// The bundle holds HEAD's tree as the checkout holds it, on its branch, the overlay what differs, and the checkout's
// own repository is not written to.
func TestSandboxSeedMaterialFromASparseCheckout(t *testing.T) {
	checkout, head := seedTestRepo(t)
	objectsBefore := seedTestGit(t, checkout, "count-objects")
	refsBefore := seedTestGit(t, checkout, "for-each-ref")
	m, err := buildSandboxSeed(context.Background(), checkout, t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	sort.Strings(m.files)
	sort.Strings(m.deleted)
	if got := strings.Join(m.files, ","); got != "a.txt,link,new.txt,u.txt" {
		t.Errorf("files = %s", got)
	}
	if got := strings.Join(m.deleted, ","); got != "dir/b.txt,gone.txt" {
		t.Errorf("deleted = %s", got)
	}
	if seedTestGit(t, checkout, "count-objects") != objectsBefore || seedTestGit(t, checkout, "for-each-ref") != refsBefore {
		t.Error("building the seed wrote to the checkout's repository")
	}
	clone := filepath.Join(t.TempDir(), "clone")
	seedTestGit(t, filepath.Dir(clone), "clone", "-q", m.bundle, clone)
	if got := seedTestGit(t, clone, "ls-tree", "-r", "--name-only", "HEAD"); got != strings.Join([]string{".gitignore", "a.txt", "dir/b.txt", "gone.txt", "run.sh"}, "\n") {
		t.Errorf("the bundle's tree = %q", got)
	}
	if branch := seedTestGit(t, clone, "symbolic-ref", "--short", "HEAD"); branch != "feature/seed" {
		t.Errorf("the clone is on %q", branch)
	}
	if msg := seedTestGit(t, clone, "log", "-1", "--format=%B"); !strings.Contains(msg, head) || !strings.Contains(msg, "feature/seed") {
		t.Errorf("the seed's commit message = %q", msg)
	}
}

// fakeSandbox is the exec WebSocket of one sandbox whose filesystem is root: tar-in extracts there, run runs argv with
// the sandbox's paths moved under root, and the seed routes are recorded.
type fakeSandbox struct {
	t        *testing.T
	root     string
	srv      *httptest.Server
	mu       sync.Mutex
	ops      []string
	progress int
	ends     []map[string]interface{}
	sessions []string
	state    string // state returned to the job service's seed watch
	// runTakes is how long each run takes before its command starts: a slow clone of the bundle.
	runTakes time.Duration
	// progressDuringRun is how many progress reports arrived while a run was under way.
	progressDuringRun int
	running           bool
	// tarInCuts tells each tar-in in order what to do instead of extracting: "1012" closes the socket after the
	// tar's first bytes, as a deploy's apiserver handover does; "exit2" answers a non-zero exit in the sandbox.
	tarInCuts []string
	// refuseNext answers the next exec's upgrade with an HTTP status, as a stopping apiserver's 503.
	refuseNext int
}

func newFakeSandbox(t *testing.T) *fakeSandbox {
	f := &fakeSandbox{t: t, root: t.TempDir()}
	f.srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		f.mu.Lock()
		f.sessions = append(f.sessions, r.Header.Get("X-Orbit-Session-Id"))
		state := f.state
		f.mu.Unlock()
		switch {
		case r.URL.Path == "/api/runner/sandboxes/page":
			_, _ = io.WriteString(w, `{"items":[{"id":"sbx-9","state":"`+state+`"}]}`)
		case r.URL.Path == "/api/runner/sandboxes/sbx-9/seed/progress" && r.Method == http.MethodPost:
			f.mu.Lock()
			f.progress++
			if f.running {
				f.progressDuringRun++
			}
			f.mu.Unlock()
			w.WriteHeader(http.StatusNoContent)
		case r.URL.Path == "/api/runner/sandboxes/sbx-9/seed/end" && r.Method == http.MethodPost:
			var body map[string]interface{}
			_ = json.NewDecoder(r.Body).Decode(&body)
			f.mu.Lock()
			f.ends = append(f.ends, body)
			f.mu.Unlock()
			_, _ = io.WriteString(w, `{"id":"sbx-9","state":"RUNNING"}`)
		case r.URL.Path == "/api/sandboxes/sbx-9/exec":
			f.exec(w, r)
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(f.srv.Close)
	return f
}

// inside moves a sandbox path under root.
func (f *fakeSandbox) inside(s string) string {
	s = strings.ReplaceAll(s, sandboxSeedStaging, f.root+sandboxSeedStaging)
	return strings.ReplaceAll(s, "/work", f.root+"/work")
}

func (f *fakeSandbox) exec(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	f.mu.Lock()
	f.ops = append(f.ops, q.Get("op")+" "+q.Get("path"))
	refuse := f.refuseNext
	f.refuseNext = 0
	f.mu.Unlock()
	if refuse != 0 {
		relayRefuse(w, refuse, "", "The apiserver is stopping: try again")
		return
	}
	c := relayAccept(f.t, w, r)
	c.SetReadLimit(8 << 20)
	ctx := context.Background()
	switch q.Get("op") {
	case "tar-in":
		f.mu.Lock()
		cut := ""
		if len(f.tarInCuts) > 0 {
			cut = f.tarInCuts[0]
			f.tarInCuts = f.tarInCuts[1:]
		}
		f.mu.Unlock()
		if cut == "exit2" {
			relaySend(c, sandboxKindStderr, "tar: this tar is refused\n")
			relayControl(c, map[string]interface{}{"type": "exit", "code": 2})
			_ = c.Close(websocket.StatusNormalClosure, "")
			return
		}
		if cut == "1012" {
			go func() {
				_, _, _ = c.Read(ctx)
				_ = c.Close(websocket.StatusServiceRestart, "The apiserver is stopping: reattach")
			}()
			return
		}
		pr, pw := io.Pipe()
		go func() {
			for {
				_, data, err := c.Read(ctx)
				if err != nil || (data[0] == sandboxKindStdin && len(data) == 1) {
					pw.Close()
					return
				}
				_, _ = pw.Write(data[1:])
			}
		}()
		err := extractForTest(pr, f.inside(q.Get("path")))
		_, _ = io.Copy(io.Discard, pr)
		code := 0
		if err != nil {
			relaySend(c, sandboxKindStderr, err.Error())
			code = 2
		}
		relayControl(c, map[string]interface{}{"type": "exit", "code": code})
	case "run":
		f.mu.Lock()
		f.running = true
		f.mu.Unlock()
		time.Sleep(f.runTakes)
		defer func() {
			f.mu.Lock()
			f.running = false
			f.mu.Unlock()
		}()
		argv := q["argv"]
		for i := range argv {
			argv[i] = f.inside(argv[i])
		}
		var stdout, stderr bytes.Buffer
		cmd := exec.Command(argv[0], argv[1:]...)
		cmd.Stdout, cmd.Stderr = &stdout, &stderr
		err := cmd.Run()
		code := 0
		var exitErr *exec.ExitError
		if errors.As(err, &exitErr) {
			code = exitErr.ExitCode()
		} else if err != nil {
			code = 127
		}
		relayControl(c, map[string]interface{}{"type": "started", "id": "cmd-1", "offset": 0})
		if stdout.Len() > 0 {
			relaySend(c, sandboxKindStdout, stdout.String())
		}
		if stderr.Len() > 0 {
			relaySend(c, sandboxKindStderr, stderr.String())
		}
		relayControl(c, map[string]interface{}{"type": "exit", "code": code})
	}
	_ = c.Close(websocket.StatusNormalClosure, "")
}

// extractForTest is the supervisor's tar-in (src/sandbox-init/tar.go) as far as a seed needs it.
func extractForTest(r io.Reader, dst string) error {
	tr := tar.NewReader(r)
	for {
		hdr, err := tr.Next()
		if err == io.EOF {
			return nil
		}
		if err != nil {
			return err
		}
		target := filepath.Join(dst, filepath.FromSlash(hdr.Name))
		if err := os.MkdirAll(filepath.Dir(target), 0o755); err != nil {
			return err
		}
		_ = os.Remove(target)
		switch hdr.Typeflag {
		case tar.TypeDir:
			err = os.MkdirAll(target, 0o755)
		case tar.TypeSymlink:
			err = os.Symlink(hdr.Linkname, target)
		case tar.TypeReg:
			var f *os.File
			if f, err = os.OpenFile(target, os.O_CREATE|os.O_WRONLY, os.FileMode(hdr.Mode)&0o777); err == nil {
				_, err = io.Copy(f, tr)
				f.Close()
			}
		}
		if err != nil {
			return err
		}
	}
}

func newTestSeeder(t *testing.T, f *fakeSandbox, checkout string, states ...string) *sandboxSeeder {
	var mu sync.Mutex
	return &sandboxSeeder{
		caller:   sandboxCaller{t: NewTransport(f.srv.URL, "runner-token"), session: "sess-seed"},
		id:       "sbx-9",
		checkout: checkout,
		scratch:  t.TempDir(),
		state: func(ctx context.Context) (string, error) {
			mu.Lock()
			defer mu.Unlock()
			state := states[0]
			if len(states) > 1 {
				states = states[1:]
			}
			return state, nil
		},
	}
}

func shortSeedPoll(t *testing.T) {
	old := sandboxSeedPollEvery
	sandboxSeedPollEvery = 10 * time.Millisecond
	t.Cleanup(func() { sandboxSeedPollEvery = old })
}

// A create that waits for capacity is QUEUED before it reaches SEEDING: the seed waits through the queue too, rather
// than leaving the sandbox in SEEDING with no seed coming.
func TestSandboxSeederWaitsThroughTheQueue(t *testing.T) {
	shortSeedPoll(t)
	checkout, _ := seedTestRepo(t)
	f := newFakeSandbox(t)
	newTestSeeder(t, f, checkout, "QUEUED", "QUEUED", "PROVISIONING", "QUEUED", "STARTING", "SEEDING").run(context.Background())

	f.mu.Lock()
	defer f.mu.Unlock()
	if len(f.ends) != 1 || f.ends[0]["failure"] != nil {
		t.Fatalf("seed ends = %+v, want one with no failure after the queue", f.ends)
	}
}

// The engine has gone cold while its sandbox waits for room. Retiring its supervisor cancels the seed watch.
func TestSandboxSeedSurvivesColdSupervisorRetirement(t *testing.T) {
	shortSeedPoll(t)
	checkout, head := seedTestRepo(t)
	f := newFakeSandbox(t)
	f.state = "QUEUED"
	r, live := newRetireRig(t, retireA)
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	r.pool.installDetach(live[retireA], cancel)
	svc := &bgJobService{
		sessionID: retireA, pool: r.pool, leaseCtx: ctx, t: NewTransport(f.srv.URL, "runner-token"),
		execDir: checkout, scratchDir: t.TempDir(),
	}
	if resp := svc.startSandboxSeed(map[string]interface{}{"sandbox": "sbx-9"}); !resp.OK {
		t.Fatal(resp.Error)
	}
	waitFor(t, "the first sandbox read", func() bool {
		f.mu.Lock()
		defer f.mu.Unlock()
		return len(f.sessions) > 0
	})
	r.clock.Advance(57 * time.Minute)
	retired := r.retire(nil)
	if r.pool.backgroundJobTotal() != 1 || len(r.pool.backgroundJobCounts()) != 0 {
		t.Error("the queued seed should prevent idle sleep without taking a runner slot")
	}
	f.mu.Lock()
	f.state = "SEEDING"
	f.mu.Unlock()
	waitFor(t, "the seed watch to finish", func() bool {
		_, busy := sandboxSeeds.Load("sbx-9")
		return !busy
	})
	f.mu.Lock()
	defer f.mu.Unlock()
	if len(retired) != 0 || f.progress == 0 || len(f.ends) != 1 || f.ends[0]["failure"] != nil {
		t.Fatalf("after 57 min queued: retired %v, seed context %v, progress %d, ends %v", retired, ctx.Err(), f.progress, f.ends)
	}
	if !strings.Contains(seedTestGit(t, f.inside("/work"), "log", "-1", "--format=%s"), head) {
		t.Fatal("the queued checkout did not reach /work")
	}
	assertRetired(t, r.retire(nil), retireA)
}

// The seed waits through STARTING, then sends the bundle, clones it into /work, applies the deletions and the overlay,
// and tells the server it moved and that it ended with no failure: /work's git status reads as the checkout's does.
func TestSandboxSeederSeedsTheCheckoutIntoWork(t *testing.T) {
	shortSeedPoll(t)
	checkout, head := seedTestRepo(t)
	f := newFakeSandbox(t)
	newTestSeeder(t, f, checkout, "STARTING", "STARTING", "SEEDING").run(context.Background())

	f.mu.Lock()
	defer f.mu.Unlock()
	if got := strings.Join(f.ops, "|"); got != "tar-in "+sandboxSeedStaging+"|run |tar-in /work" {
		t.Errorf("the seed's execs = %s", got)
	}
	if len(f.ends) != 1 || f.ends[0]["failure"] != nil {
		t.Fatalf("seed ends = %+v, want one with no failure", f.ends)
	}
	if _, has := f.ends[0]["failure"]; !has {
		t.Error("the end names no failure field; the server reads null as success")
	}
	if f.progress < 2 {
		t.Errorf("progress reports = %d, want one before the bytes and one after the clone at least", f.progress)
	}
	for _, s := range f.sessions {
		if s != "sess-seed" {
			t.Errorf("a seed call named session %q", s)
		}
	}
	work := filepath.Join(f.root, "work")
	out, err := exec.Command("git", "-C", work, "status", "--porcelain", "--untracked-files=all").Output()
	if err != nil {
		t.Fatal(err)
	}
	status := strings.TrimRight(string(out), "\n")
	want := []string{" M a.txt", " D dir/b.txt", " D gone.txt", "?? link", "?? new.txt", "?? u.txt"}
	if got := strings.Split(status, "\n"); strings.Join(got, "|") != strings.Join(want, "|") {
		t.Errorf("git status in /work =\n%s\nwant\n%s", status, strings.Join(want, "\n"))
	}
	if data, _ := os.ReadFile(filepath.Join(work, "a.txt")); string(data) != "one\ntwo\n" {
		t.Errorf("a.txt = %q", data)
	}
	if target, _ := os.Readlink(filepath.Join(work, "link")); target != "a.txt" {
		t.Errorf("link -> %q", target)
	}
	if info, err := os.Stat(filepath.Join(work, "run.sh")); err != nil || info.Mode()&0o111 == 0 {
		t.Errorf("run.sh lost its executable bit: %v %v", info, err)
	}
	for _, absent := range []string{"docs/big", "debug.log", ".orbit-seed"} {
		if _, err := os.Lstat(filepath.Join(work, absent)); err == nil {
			t.Errorf("%s is in /work", absent)
		}
	}
	if _, err := os.Stat(f.root + sandboxSeedStaging); err == nil {
		t.Error("the staging directory was left behind")
	}
	if remotes := seedTestGit(t, work, "remote"); remotes != "" {
		t.Errorf("/work has remotes %q, pointing at a bundle that is gone", remotes)
	}
	if msg := seedTestGit(t, work, "log", "-1", "--format=%s"); msg != "Orbit seed of feature/seed at "+head {
		t.Errorf("/work's commit = %q", msg)
	}
}

// The clone of the bundle into /work moves no byte over the connection, and a large checkout's takes minutes under
// gVisor (2.5 GB took 124 s on .3, T18): the seed keeps telling the server it is at work, so SEEDING's 120 s stall
// allowance does not end a seed that is cloning.
func TestSandboxSeederReportsProgressWhileTheBundleClones(t *testing.T) {
	shortSeedPoll(t)
	old := sandboxSeedProgressEvery
	sandboxSeedProgressEvery = 20 * time.Millisecond
	t.Cleanup(func() { sandboxSeedProgressEvery = old })
	checkout, _ := seedTestRepo(t)
	f := newFakeSandbox(t)
	f.runTakes = 300 * time.Millisecond
	newTestSeeder(t, f, checkout, "SEEDING").run(context.Background())

	f.mu.Lock()
	defer f.mu.Unlock()
	if len(f.ends) != 1 || f.ends[0]["failure"] != nil {
		t.Fatalf("seed ends = %+v, want one with no failure", f.ends)
	}
	if f.progressDuringRun < 5 {
		t.Errorf("progress reports while the bundle cloned = %d, want one every %s of its %s", f.progressDuringRun, sandboxSeedProgressEvery, f.runTakes)
	}
}

// A seed that fails says why, and the server is told: the sandbox runs on with seedFailure (T10, T11).
func TestSandboxSeederReportsItsFailure(t *testing.T) {
	shortSeedPoll(t)
	t.Run("not a repository", func(t *testing.T) {
		f := newFakeSandbox(t)
		newTestSeeder(t, f, t.TempDir(), "SEEDING").run(context.Background())
		if len(f.ends) != 1 || !strings.Contains(f.ends[0]["failure"].(string), "not a git repository") ||
			!strings.Contains(f.ends[0]["failure"].(string), "sandbox_mount") {
			t.Fatalf("ends = %+v", f.ends)
		}
		if len(f.ops) != 0 {
			t.Errorf("execs = %v, want none", f.ops)
		}
	})
	t.Run("/work not empty", func(t *testing.T) {
		checkout, _ := seedTestRepo(t)
		f := newFakeSandbox(t)
		if err := os.MkdirAll(filepath.Join(f.root, "work", "mine"), 0o755); err != nil {
			t.Fatal(err)
		}
		newTestSeeder(t, f, checkout, "SEEDING").run(context.Background())
		// The fake's /work is under its root, which the message names.
		failure, _ := f.ends[0]["failure"].(string)
		if len(f.ends) != 1 || !strings.HasPrefix(failure, "cloning the bundle into /work exited 4: ") || !strings.HasSuffix(failure, "/work is not empty") {
			t.Fatalf("ends = %+v", f.ends)
		}
	})
	t.Run("a sandbox that never seeds", func(t *testing.T) {
		f := newFakeSandbox(t)
		newTestSeeder(t, f, t.TempDir(), "RESOLVING", "FAILED").run(context.Background())
		if len(f.ends) != 0 || len(f.ops) != 0 {
			t.Fatalf("a failed sandbox was seeded: ends %+v, execs %v", f.ends, f.ops)
		}
	})
}

// retrySoon makes a retried copy start again at once.
func retrySoon(t *testing.T) {
	old := sandboxSeedRetryWait
	sandboxSeedRetryWait = func(int) time.Duration { return time.Millisecond }
	t.Cleanup(func() { sandboxSeedRetryWait = old })
}

// A copy cut mid-stream by a deploy's apiserver handover (close 1012) starts over, whole: the seed lands in
// /work as an uncut seed's does, over what the cut attempt left in the staging directory.
func TestSandboxSeederRetriesACutCopy(t *testing.T) {
	shortSeedPoll(t)
	retrySoon(t)
	checkout, _ := seedTestRepo(t)
	f := newFakeSandbox(t)
	f.tarInCuts = []string{"1012"}
	newTestSeeder(t, f, checkout, "SEEDING").run(context.Background())

	f.mu.Lock()
	defer f.mu.Unlock()
	want := "tar-in " + sandboxSeedStaging + "|tar-in " + sandboxSeedStaging + "|run |tar-in /work"
	if got := strings.Join(f.ops, "|"); got != want {
		t.Errorf("the seed's execs = %s", got)
	}
	if len(f.ends) != 1 || f.ends[0]["failure"] != nil {
		t.Fatalf("seed ends = %+v, want one with no failure", f.ends)
	}
	work := filepath.Join(f.root, "work")
	out, err := exec.Command("git", "-C", work, "status", "--porcelain", "--untracked-files=all").Output()
	if err != nil {
		t.Fatal(err)
	}
	status := strings.TrimRight(string(out), "\n")
	wantStatus := []string{" M a.txt", " D dir/b.txt", " D gone.txt", "?? link", "?? new.txt", "?? u.txt"}
	if got := strings.Split(status, "\n"); strings.Join(got, "|") != strings.Join(wantStatus, "|") {
		t.Errorf("git status in /work =\n%s\nwant\n%s", status, strings.Join(wantStatus, "\n"))
	}
	if data, _ := os.ReadFile(filepath.Join(work, "a.txt")); string(data) != "one\ntwo\n" {
		t.Errorf("a.txt = %q", data)
	}
}

// Neither a refusal nor a non-zero exit in the sandbox is a dropped connection: neither is retried.
func TestSandboxSeederDoesNotRetryARefusalOrAFailure(t *testing.T) {
	shortSeedPoll(t)
	t.Run("refused", func(t *testing.T) {
		retrySoon(t)
		checkout, _ := seedTestRepo(t)
		f := newFakeSandbox(t)
		f.refuseNext = http.StatusServiceUnavailable
		newTestSeeder(t, f, checkout, "SEEDING").run(context.Background())

		f.mu.Lock()
		defer f.mu.Unlock()
		if got := strings.Join(f.ops, "|"); got != "tar-in "+sandboxSeedStaging {
			t.Errorf("the seed's execs = %s, want the one refused attempt", got)
		}
		failure, _ := f.ends[0]["failure"].(string)
		if len(f.ends) != 1 || !strings.Contains(failure, "The apiserver is stopping: try again") {
			t.Errorf("ends = %+v", f.ends)
		}
	})
	t.Run("failed in the sandbox", func(t *testing.T) {
		retrySoon(t)
		checkout, _ := seedTestRepo(t)
		f := newFakeSandbox(t)
		f.tarInCuts = []string{"exit2"}
		newTestSeeder(t, f, checkout, "SEEDING").run(context.Background())

		f.mu.Lock()
		defer f.mu.Unlock()
		if got := strings.Join(f.ops, "|"); got != "tar-in "+sandboxSeedStaging {
			t.Errorf("the seed's execs = %s, want the one failed attempt", got)
		}
		failure, _ := f.ends[0]["failure"].(string)
		if len(f.ends) != 1 || !strings.Contains(failure, "the copy failed in the sandbox (exit 2)") {
			t.Errorf("ends = %+v", f.ends)
		}
	})
}

// A connection that keeps dropping ends the seed after a bounded number of attempts, naming the cause; the
// bundle's copy is the only step that ran, so /work is untouched.
func TestSandboxSeederGivesUpAfterBoundedRetries(t *testing.T) {
	shortSeedPoll(t)
	retrySoon(t)
	checkout, _ := seedTestRepo(t)
	f := newFakeSandbox(t)
	f.tarInCuts = []string{"1012", "1012", "1012", "1012"}
	newTestSeeder(t, f, checkout, "SEEDING").run(context.Background())

	f.mu.Lock()
	defer f.mu.Unlock()
	attempts := 0
	for _, op := range f.ops {
		if strings.HasPrefix(op, "tar-in") {
			attempts++
		}
	}
	if attempts != sandboxSeedCopyAttempts {
		t.Errorf("the bundle's copy ran %d times, want the bounded %d", attempts, sandboxSeedCopyAttempts)
	}
	if len(f.ops) != attempts {
		t.Errorf("the seed's execs = %v, want only the bundle's attempts: the clone never ran", f.ops)
	}
	failure, _ := f.ends[0]["failure"].(string)
	if len(f.ends) != 1 || !strings.Contains(failure, "the server restarted during the copy (close 1012: The apiserver is stopping: reattach)") {
		t.Errorf("ends = %+v", f.ends)
	}
	if _, err := os.Lstat(filepath.Join(f.root, "work")); err == nil {
		t.Error("/work was made for a seed that never got its bundle in")
	}
}

// seed checkout needs a session to seed from; from one, the create answers what became of the request to its runner.
func TestSandboxCreateWithSeedCheckout(t *testing.T) {
	created := 0
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		created++
		_, _ = io.WriteString(w, `{"id":"sbx-9","state":"RESOLVING"}`)
	}))
	defer srv.Close()
	tr := NewTransport(srv.URL, "runner-token")
	if _, err := runSandboxTool(tr, "", "sandbox_create", map[string]interface{}{"purpose": "Seed the checkout", "seed": "checkout"}); err == nil || !strings.Contains(err.Error(), "not a session") {
		t.Fatalf("err = %v", err)
	}
	if created != 0 {
		t.Fatal("a seed with no session to seed from created a sandbox")
	}
	t.Setenv(envBgSocket, "")
	t.Setenv(envBgToken, "")
	data, err := runSandboxTool(tr, "sess-1", "sandbox_create", map[string]interface{}{"purpose": "Seed the checkout", "seed": "checkout"})
	if err != nil {
		t.Fatal(err)
	}
	seed, _ := data.(map[string]interface{})["seed"].(string)
	if !strings.HasPrefix(seed, "not started: ") || !strings.Contains(seed, "orbit sandbox cp") || !strings.Contains(seed, "sandbox_mount") {
		t.Errorf("seed = %q", seed)
	}
	data, _ = runSandboxTool(tr, "sess-1", "sandbox_create", map[string]interface{}{"purpose": "Seed nothing", "seed": "none"})
	if _, has := data.(map[string]interface{})["seed"]; has {
		t.Errorf("a create with no seed says %+v", data)
	}
}
