package main

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func TestSharedCodexStateIsAbsolutePrivateAndPartitionedByCodexHome(t *testing.T) {
	root := t.TempDir()
	t.Setenv("ORBIT_HOME", filepath.Join(root, "relative-orbit-home"))

	first, err := sharedCodexStateForEnv([]string{"HOME=/users/alice"}, root)
	if err != nil {
		t.Fatal(err)
	}
	second, err := sharedCodexStateForEnv([]string{"CODEX_HOME=/users/alice/.codex"}, root)
	if err != nil {
		t.Fatal(err)
	}
	other, err := sharedCodexStateForEnv([]string{"CODEX_HOME=/users/bob/.codex"}, root)
	if err != nil {
		t.Fatal(err)
	}
	if !filepath.IsAbs(first.Dir) {
		t.Fatalf("shared state path is relative: %q", first.Dir)
	}
	if first.Dir != second.Dir || first.Partition != second.Partition {
		t.Fatalf("equivalent CODEX_HOME values selected different state: %#v vs %#v", first, second)
	}
	if other.Dir == first.Dir || other.Partition == first.Partition {
		t.Fatalf("different CODEX_HOME values selected the same state: %#v vs %#v", first, other)
	}
	relative, err := sharedCodexStateForEnv([]string{"CODEX_HOME=relative-codex"}, root)
	if err != nil {
		t.Fatal(err)
	}
	wantRelativeHome := filepath.Join(root, "relative-codex")
	if relative.CodexHome != wantRelativeHome {
		t.Fatalf("relative CODEX_HOME = %q, want %q", relative.CodexHome, wantRelativeHome)
	}
	bootstrapEnv := envWithValue([]string{"CODEX_HOME=relative-codex", "HOME=/users/alice"}, "CODEX_HOME", relative.CodexHome)
	if got := envValue(bootstrapEnv, "CODEX_HOME"); got != wantRelativeHome {
		t.Fatalf("bootstrap CODEX_HOME = %q, want %q", got, wantRelativeHome)
	}
	if runtime.GOOS != "windows" {
		for _, dir := range []string{filepath.Dir(first.Dir), first.Dir, other.Dir} {
			info, err := os.Stat(dir)
			if err != nil {
				t.Fatal(err)
			}
			if got := info.Mode().Perm(); got != machineHomePerm {
				t.Fatalf("%s mode = %04o, want %04o", dir, got, machineHomePerm)
			}
		}
	}
}

func TestEnsureSharedCodexStateRejectsFileAndSymlink(t *testing.T) {
	root := t.TempDir()
	t.Setenv("ORBIT_HOME", root)
	partition := codexStatePartition("/users/alice/.codex")
	stateRoot := codexStateRoot()
	if err := os.WriteFile(stateRoot, []byte("not a directory"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := ensureSharedCodexStateDir(partition); err == nil {
		t.Fatal("ordinary file was accepted as codex state root")
	}
	if err := os.Remove(stateRoot); err != nil {
		t.Fatal(err)
	}
	target := filepath.Join(root, "target")
	if err := os.Mkdir(target, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(target, stateRoot); err != nil {
		t.Fatal(err)
	}
	if _, err := ensureSharedCodexStateDir(partition); err == nil {
		t.Fatal("symlink was accepted as codex state root")
	}
}

func TestResolveCodexStateKeepsSuccessfulLegacySessionSticky(t *testing.T) {
	root := t.TempDir()
	t.Setenv("ORBIT_HOME", filepath.Join(root, "orbit"))
	scratch := filepath.Join(root, "run")
	legacy := filepath.Join(scratch, "codex-state")
	if err := os.MkdirAll(legacy, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(legacy, "state_5.sqlite"), []byte("db"), 0o600); err != nil {
		t.Fatal(err)
	}
	env := []string{"HOME=/users/alice"}
	selected, err := resolveCodexStateDir(scratch, "thread-1", nil, env, root)
	if err != nil {
		t.Fatal(err)
	}
	if selected.Layout != codexStateLayoutLegacy || selected.Shared {
		t.Fatalf("successful legacy session selected %#v", selected)
	}
	want, err := filepath.Abs(legacy)
	if err != nil {
		t.Fatal(err)
	}
	if selected.Dir != want {
		t.Fatalf("legacy dir = %q, want %q", selected.Dir, want)
	}
}

func TestResolveCodexStateIgnoresHalfInitializedLegacyDirWithoutRuntime(t *testing.T) {
	root := t.TempDir()
	t.Setenv("ORBIT_HOME", filepath.Join(root, "orbit"))
	scratch := filepath.Join(root, "run")
	legacy := filepath.Join(scratch, "codex-state")
	if err := os.MkdirAll(legacy, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(legacy, "state_5.sqlite"), []byte("partial"), 0o600); err != nil {
		t.Fatal(err)
	}
	selected, err := resolveCodexStateDir(scratch, "", nil, []string{"HOME=/users/alice"}, root)
	if err != nil {
		t.Fatal(err)
	}
	if selected.Layout != codexStateLayoutShared || !selected.Shared {
		t.Fatalf("pre-thread failure selected %#v, want shared state", selected)
	}
}

func TestResolveCodexStateMarkerWinsAndCustomProviderStaysLocal(t *testing.T) {
	root := t.TempDir()
	t.Setenv("ORBIT_HOME", filepath.Join(root, "orbit"))
	scratch := filepath.Join(root, "run")
	partition := codexStatePartition("/users/alice/.codex")
	meta := &sessionMeta{
		CodexStateLayout:    codexStateLayoutShared,
		CodexStatePartition: partition,
		CodexStateHome:      "/users/alice/.codex",
	}
	selected, err := resolveCodexStateDir(scratch, "thread-1", meta, []string{"OPENAI_API_KEY=secret"}, root)
	if err != nil {
		t.Fatal(err)
	}
	if !selected.Shared || selected.Partition != partition {
		t.Fatalf("persisted shared marker did not win: %#v", selected)
	}
	if selected.CodexHome != "/users/alice/.codex" {
		t.Fatalf("persisted shared home did not stay sticky: %#v", selected)
	}

	missingHomeMeta := &sessionMeta{
		CodexStateLayout:    codexStateLayoutShared,
		CodexStatePartition: partition,
	}
	if _, err := resolveCodexStateDir(scratch, "thread-1", missingHomeMeta, []string{"HOME=/users/bob"}, root); err == nil {
		t.Fatal("shared marker without its original home accepted a mismatched current HOME")
	}
	selected, err = resolveCodexStateDir(scratch, "thread-1", missingHomeMeta, []string{"HOME=/users/alice"}, root)
	if err != nil {
		t.Fatalf("compatible pre-home marker failed: %v", err)
	}
	if selected.CodexHome != "/users/alice/.codex" || selected.Partition != partition {
		t.Fatalf("compatible pre-home marker selected %#v", selected)
	}

	customScratch := filepath.Join(root, "custom-run")
	selected, err = resolveCodexStateDir(customScratch, "", nil, []string{"HOME=/users/alice", "OPENAI_BASE_URL=https://example.test/v1"}, root)
	if err != nil {
		t.Fatal(err)
	}
	if selected.Layout != codexStateLayoutIsolated || selected.Shared {
		t.Fatalf("custom provider selected %#v, want a home of its own", selected)
	}

	// The marker is persisted before app-server spawn, so a failed first spawn may
	// leave no SQLite file, or a legacy backfill it never finished. Neither holds a
	// thread, so the session is placed afresh, and stays local.
	localMeta := &sessionMeta{CodexStateLayout: codexStateLayoutLegacy}
	selected, err = resolveCodexStateDir(customScratch, "", localMeta, []string{"HOME=/users/alice", "OPENAI_API_KEY=secret"}, root)
	if err != nil {
		t.Fatalf("pre-thread local retry failed: %v", err)
	}
	if selected.Layout != codexStateLayoutIsolated || selected.Shared {
		t.Fatalf("pre-thread local retry selected %#v", selected)
	}
}

// A credential-isolated session runs in a CODEX_HOME of its own and borrows nothing from the
// runner's: not its configuration (config.toml, AGENTS.md, rules, skills, prompts, plugins), not
// its history, not its login. The session's configuration is the one Orbit builds for it — the `-c`
// overrides and the injected credentials — and its history is its own threads and nothing else, so
// Codex has none of the runner's history to backfill. Every start keeps what Codex wrote there.
func TestIsolatedCodexHomeBorrowsNothingFromTheRunner(t *testing.T) {
	root := t.TempDir()
	t.Setenv("ORBIT_HOME", filepath.Join(root, "orbit"))
	realHome := filepath.Join(root, "user", ".codex")
	for _, dir := range []string{"rules", "skills", "prompts", "plugins", ".tmp", "archived_sessions", filepath.Join("sessions", "2026", "09", "30")} {
		if err := os.MkdirAll(filepath.Join(realHome, dir), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	const config = "model = \"gpt-5.5\"\n"
	for name, body := range map[string]string{
		"config.toml": config,
		"AGENTS.md":   "# the runner user's own instructions\n",
		"auth.json":   `{"tokens":"the runner's own"}`,
		filepath.Join("sessions", "2026", "09", "30", "rollout-2026-09-30T08-00-00-history.jsonl"): "{}\n",
	} {
		if err := os.WriteFile(filepath.Join(realHome, name), []byte(body), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	env := []string{"HOME=" + filepath.Join(root, "user"), "OPENAI_BASE_URL=https://gateway.test/v1", "OPENAI_API_KEY=sk-pool"}
	scratch := filepath.Join(root, "run")

	selected, err := resolveCodexStateDir(scratch, "", nil, env, root)
	if err != nil {
		t.Fatal(err)
	}
	home, err := filepath.Abs(filepath.Join(scratch, "codex-home"))
	if err != nil {
		t.Fatal(err)
	}
	if selected.Layout != codexStateLayoutIsolated || selected.Shared || selected.CodexHome != home || selected.Dir != home {
		t.Fatalf("selected %#v, want state and CODEX_HOME both %s", selected, home)
	}
	if runtime.GOOS != "windows" {
		if info, err := os.Stat(home); err != nil || info.Mode().Perm() != machineHomePerm {
			t.Fatalf("the session's home: %v, %v", info, err)
		}
	}
	// Nothing of the runner's home is in it — not as a file, not as a link: a link is exactly how
	// the runner's own configuration and login used to leak into a session.
	for _, name := range []string{"config.toml", "AGENTS.md", "rules", "skills", "prompts", "plugins", ".tmp", "sessions", "archived_sessions", "auth.json"} {
		if _, err := os.Lstat(filepath.Join(home, name)); !errors.Is(err, os.ErrNotExist) {
			t.Fatalf("%s is in the session's home (%v), want nothing of the runner's home borrowed", name, err)
		}
	}

	// What Codex writes is the session's, and outlives a restart.
	rollout := filepath.Join(home, "sessions", "2026", "10", "01", "rollout-2026-10-01T16-40-29-thread-1.jsonl")
	if err := os.MkdirAll(filepath.Dir(rollout), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(rollout, []byte("{}\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(home, "config.toml"), []byte("its own"), 0o600); err != nil {
		t.Fatal(err)
	}
	// And the real home changes between two starts.
	if err := os.WriteFile(filepath.Join(realHome, "AGENTS.md"), []byte("# instructions\n"), 0o600); err != nil {
		t.Fatal(err)
	}

	meta := &sessionMeta{CodexStateLayout: codexStateLayoutIsolated, CodexStateHome: home}
	again, err := resolveCodexStateDir(scratch, "thread-1", meta, env, root)
	if err != nil || again != selected {
		t.Fatalf("a resumed session selected %#v (%v), want %#v", again, err, selected)
	}
	if _, err := os.Stat(rollout); err != nil {
		t.Fatalf("the session's own thread did not survive a restart: %v", err)
	}
	if got, err := os.ReadFile(filepath.Join(home, "config.toml")); err != nil || string(got) != "its own" {
		t.Fatalf("the file Codex wrote became %q (%v)", got, err)
	}
	if got, err := os.ReadFile(filepath.Join(realHome, "config.toml")); err != nil || string(got) != config {
		t.Fatalf("the real home's config.toml became %q (%v)", got, err)
	}
}

// A session-local marker with no thread behind it holds nothing to keep — the marker is written
// before the spawn, so a first start that failed leaves one — and the session is placed as a new one
// is: in a home of its own on injected credentials, on its account's shared state without. Once there
// is a thread, the marker wins.
func TestResolveCodexStatePlacesAPreThreadSessionLocalMarkerAfresh(t *testing.T) {
	root := t.TempDir()
	t.Setenv("ORBIT_HOME", filepath.Join(root, "orbit"))
	builtIn := []string{"HOME=/users/alice"}
	injected := []string{"HOME=/users/alice", "OPENAI_API_KEY=sk-pool"}
	for _, tc := range []struct {
		layout string
		env    []string
		want   string
	}{
		{codexStateLayoutLegacy, injected, codexStateLayoutIsolated},
		{codexStateLayoutLegacy, builtIn, codexStateLayoutShared},
		{codexStateLayoutIsolated, injected, codexStateLayoutIsolated},
		{codexStateLayoutIsolated, builtIn, codexStateLayoutShared},
	} {
		selected, err := resolveCodexStateDir(filepath.Join(root, "run"), "", &sessionMeta{CodexStateLayout: tc.layout}, tc.env, root)
		if err != nil || selected.Layout != tc.want {
			t.Fatalf("%s marker, env %v: selected %#v (%v), want %s", tc.layout, tc.env, selected, err, tc.want)
		}
	}

	scratch := filepath.Join(root, "legacy-run")
	if err := os.MkdirAll(filepath.Join(scratch, "codex-state"), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(scratch, "codex-state", "state_5.sqlite"), []byte("db"), 0o600); err != nil {
		t.Fatal(err)
	}
	selected, err := resolveCodexStateDir(scratch, "thread-1", &sessionMeta{CodexStateLayout: codexStateLayoutLegacy}, injected, root)
	if err != nil || selected.Layout != codexStateLayoutLegacy {
		t.Fatalf("a legacy session with a thread selected %#v (%v)", selected, err)
	}
	// Carrying an isolated thread to an account is moveCodexThreadToClaimedAccount's; resolving keeps it.
	selected, err = resolveCodexStateDir(filepath.Join(root, "isolated-run"), "thread-1", &sessionMeta{CodexStateLayout: codexStateLayoutIsolated}, builtIn, root)
	if err != nil || selected.Layout != codexStateLayoutIsolated {
		t.Fatalf("an isolated session with a thread selected %#v (%v)", selected, err)
	}
}

func TestCodexPlanUsageRejectsCustomCredentialState(t *testing.T) {
	root := t.TempDir()
	t.Setenv("ORBIT_HOME", filepath.Join(root, "orbit"))
	for _, env := range [][]string{
		{"HOME=/users/alice", "OPENAI_API_KEY=secret"},
		{"HOME=/users/alice", "OPENAI_BASE_URL=https://example.test/v1"},
	} {
		if _, err := codexPlanUsageStateForEnv(env, root); err == nil {
			t.Fatalf("custom credential env %#v was allowed to use plan-usage shared state", env)
		}
	}
	state, err := codexPlanUsageStateForEnv([]string{"HOME=/users/alice"}, root)
	if err != nil || !state.Shared {
		t.Fatalf("built-in plan usage state = %#v, %v", state, err)
	}
}

func TestSessionMetaPreservesCodexStateLayout(t *testing.T) {
	scratch := t.TempDir()
	job := &ClaimedSession{SessionUUID: "session-1", Provider: providerCodex, Title: "test"}
	partition := codexStatePartition("/users/alice/.codex")
	writeSessionMetaWithCodexState(scratch, job, "/repo", codexStateLayoutShared, partition, "/users/alice/.codex")
	writeSessionMeta(scratch, job, "/repo")
	meta := readSessionMeta(filepath.Join(scratch, "meta.json"))
	if meta == nil {
		t.Fatal("session meta was not written")
	}
	if meta.CodexStateLayout != codexStateLayoutShared || meta.CodexStatePartition != partition {
		t.Fatalf("codex state marker was not preserved: %#v", meta)
	}
	if meta.CodexStateHome != "/users/alice/.codex" {
		t.Fatalf("codex state home was not preserved: %#v", meta)
	}
}

func TestCodexStateInitGateSharesSuccessAndRetriesFailure(t *testing.T) {
	gate := newCodexStateInitGate()
	var calls atomic.Int32
	if err := gate.wait(context.Background(), "success", func() error {
		calls.Add(1)
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if err := gate.wait(context.Background(), "success", func() error {
		calls.Add(1)
		return errors.New("must not run")
	}); err != nil {
		t.Fatal(err)
	}
	if got := calls.Load(); got != 1 {
		t.Fatalf("successful initialization callback count = %d, want 1", got)
	}

	wantErr := errors.New("first attempt failed")
	if err := gate.wait(context.Background(), "retry", func() error {
		calls.Add(1)
		return wantErr
	}); !errors.Is(err, wantErr) {
		t.Fatalf("first failure = %v, want %v", err, wantErr)
	}
	if err := gate.wait(context.Background(), "retry", func() error {
		calls.Add(1)
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if got := calls.Load(); got != 3 {
		t.Fatalf("callback count after retry = %d, want 3", got)
	}
}

func TestCodexStateInitGateSingleflightsConcurrentWaiters(t *testing.T) {
	gate := newCodexStateInitGate()
	started := make(chan struct{})
	release := make(chan struct{})
	var calls atomic.Int32
	const waiterCount = 16
	var waiters sync.WaitGroup
	errs := make(chan error, waiterCount)
	for range waiterCount {
		waiters.Add(1)
		go func() {
			defer waiters.Done()
			errs <- gate.wait(context.Background(), "shared", func() error {
				if calls.Add(1) == 1 {
					close(started)
				}
				<-release
				return nil
			})
		}()
	}
	<-started
	close(release)
	waiters.Wait()
	close(errs)
	for err := range errs {
		if err != nil {
			t.Fatal(err)
		}
	}
	if got := calls.Load(); got != 1 {
		t.Fatalf("concurrent bootstrap callback count = %d, want 1", got)
	}
}

func TestRetryableCodexStateInitErrorIsLimitedToBackfillLease(t *testing.T) {
	for _, message := range []string{
		"initialize: timed out waiting for state db backfill at /state",
	} {
		if !retryableCodexStateInitError(errors.New(message)) {
			t.Fatalf("known backfill wait %q was not retryable", message)
		}
	}
	for _, message := range []string{
		"initialize: unsupported protocol",
		"state db backfill already running at /state",
		"state db backfill not complete at /state",
		"permission denied",
		"database disk image is malformed",
		"codex app-server closed",
	} {
		if retryableCodexStateInitError(errors.New(message)) {
			t.Fatalf("permanent initialization failure %q was retryable", message)
		}
	}
}

func TestCodexStderrStateInitFailureIsLimitedToCodexOwnLine(t *testing.T) {
	// The line the runner recorded when a session lost its start to a concurrent one.
	failure := "Error: failed to initialize sqlite state runtime under /root/.orbit/codex-state/b30327ab8049b1dbefb89e92: " +
		"failed to initialize state runtime at /root/.orbit/codex-state/b30327ab8049b1dbefb89e92"
	if !codexStderrIsStateInitFailure(failure) {
		t.Fatal("codex state runtime failure was not recognized on stderr")
	}
	for _, line := range []string{
		"ERROR codex_core: exec rejected by user",
		"WARNING: proceeding, even though we could not create PATH aliases",
		"thread/start failed: unsupported protocol",
		"",
	} {
		if codexStderrIsStateInitFailure(line) {
			t.Fatalf("unrelated stderr %q was read as a state init failure", line)
		}
	}
}

func TestCodexHandshakeRetriesOnlyBoundedStateInitFailures(t *testing.T) {
	closed := errors.New("codex app-server closed")
	for _, tc := range []struct {
		name        string
		retriesLeft int
		stateFailed bool
		handshake   error
		session     error
		want        bool
	}{
		{"SQLite collision", 1, true, closed, nil, true},
		{"SQLite retries spent", 0, true, closed, nil, false},
		{"unrelated process exit", 1, false, closed, nil, false},
		{"attempt timed out", 1, false, context.DeadlineExceeded, nil, true},
		{"timeout retry spent", 0, false, context.DeadlineExceeded, nil, false},
		{"session deadline", 1, false, context.DeadlineExceeded, context.DeadlineExceeded, false},
		{"session cancelled", 1, true, closed, context.Canceled, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if got := shouldRetryCodexHandshake(tc.retriesLeft, tc.stateFailed, tc.handshake, tc.session); got != tc.want {
				t.Errorf("retry = %t, want %t", got, tc.want)
			}
		})
	}
}

func TestRetryCodexStateInitializationRetriesOnlyLeaseWaits(t *testing.T) {
	var calls atomic.Int32
	err := retryCodexStateInitialization(context.Background(), time.Millisecond, func(context.Context) error {
		if calls.Add(1) == 1 {
			return errors.New("timed out waiting for state db backfill at /state")
		}
		return nil
	})
	if err != nil || calls.Load() != 2 {
		t.Fatalf("lease retry = (%v, %d calls), want success after 2", err, calls.Load())
	}

	calls.Store(0)
	wantErr := errors.New("database disk image is malformed")
	err = retryCodexStateInitialization(context.Background(), time.Millisecond, func(context.Context) error {
		calls.Add(1)
		return wantErr
	})
	if !errors.Is(err, wantErr) || calls.Load() != 1 {
		t.Fatalf("permanent failure = (%v, %d calls), want immediate %v", err, calls.Load(), wantErr)
	}
}

func TestCodexStateInitWaiterCancellationDoesNotStopBootstrap(t *testing.T) {
	gate := newCodexStateInitGate()
	started := make(chan struct{})
	release := make(chan struct{})
	firstCtx, cancelFirst := context.WithCancel(context.Background())
	firstDone := make(chan error, 1)
	go func() {
		firstDone <- gate.wait(firstCtx, "state", func() error {
			close(started)
			<-release
			return nil
		})
	}()
	<-started
	cancelFirst()
	if err := <-firstDone; !errors.Is(err, context.Canceled) {
		t.Fatalf("cancelled leader waiter = %v, want context.Canceled", err)
	}

	var followerCallback atomic.Int32
	followerDone := make(chan error, 1)
	go func() {
		followerDone <- gate.wait(context.Background(), "state", func() error {
			followerCallback.Add(1)
			return errors.New("must not become a second bootstrap")
		})
	}()
	close(release)
	if err := <-followerDone; err != nil {
		t.Fatal(err)
	}
	if got := followerCallback.Load(); got != 0 {
		t.Fatalf("follower started %d extra bootstrap(s)", got)
	}
}

func TestCodexStderrDiagnosticClassifiesRecoverableLines(t *testing.T) {
	tests := []struct {
		name      string
		line      string
		component string
		code      string
		// Empty: the diagnostic carries no phase at all.
		phase string
	}{
		{
			name:      "model catalog",
			line:      "2026-10-03T15:27:44.249024Z ERROR codex_models_manager::manager: failed to refresh available models: unexpected status 401 Unauthorized: Your authentication token has been invalidated. Please try signing in again.",
			component: "model_catalog",
			code:      "token_invalidated",
			phase:     "startup",
		},
		{
			name:      "mcp transport",
			line:      `2026-10-03T15:27:45.110778Z ERROR rmcp::transport::worker: worker quit with fatal: Transport channel closed, when UnexpectedServerResponse("HTTP 401: {\\"error\\":{\\"code\\":\\"token_invalidated\\"}}")`,
			component: "mcp_transport",
			code:      "token_invalidated",
			phase:     "startup",
		},
		// A catalog refresh that failed for any other reason is just as non-fatal, and it also
		// runs mid-turn, so these carry no phase.
		{
			name:      "model catalog request timed out",
			line:      "2026-10-28T15:13:06.979719Z ERROR codex_models_manager::manager: failed to refresh available models: request timed out",
			component: "model_catalog",
			code:      "timeout",
		},
		{
			name:      "model catalog child process timeout",
			line:      "2026-08-12T15:31:40.112363Z ERROR codex_models_manager::manager: failed to refresh available models: timeout waiting for child process to exit",
			component: "model_catalog",
			code:      "timeout",
		},
		{
			name:      "model catalog other status",
			line:      "2026-10-28T15:13:06.979719Z ERROR codex_models_manager::manager: failed to refresh available models: unexpected status 503 Service Unavailable",
			component: "model_catalog",
			code:      "refresh_failed",
		},
		{
			name:      "model catalog forbidden",
			line:      "2026-10-03T15:27:44.249024Z ERROR codex_models_manager::manager: failed to refresh available models: unexpected status 403 Forbidden",
			component: "model_catalog",
			code:      "refresh_failed",
		},
		{
			// A 401 is token_invalidated only when Codex says the token was invalidated.
			name:      "model catalog 401 without token_invalidated",
			line:      "2026-10-03T15:27:44.249024Z ERROR codex_models_manager::manager: failed to refresh available models: unexpected status 401 Unauthorized",
			component: "model_catalog",
			code:      "refresh_failed",
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			diagnostic, ok := codexStderrDiagnostic(tt.line)
			if !ok {
				t.Fatalf("diagnostic not recognized: %q", tt.line)
			}
			if got := diagnostic["component"]; got != tt.component {
				t.Errorf("component = %v, want %q", got, tt.component)
			}
			if got := diagnostic["code"]; got != tt.code {
				t.Errorf("code = %v, want %q", got, tt.code)
			}
			if got, has := diagnostic["phase"]; tt.phase == "" && has {
				t.Errorf("phase = %v, want none", got)
			} else if tt.phase != "" && got != tt.phase {
				t.Errorf("phase = %v, want %q", got, tt.phase)
			}
			if got := diagnostic["severity"]; got != "WARN" {
				t.Errorf("severity = %v, want WARN", got)
			}
			if got := diagnostic["impact"]; got != "degraded" {
				t.Errorf("impact = %v, want degraded", got)
			}
			if got, ok := diagnostic["recoverable"].(bool); !ok || !got {
				t.Errorf("recoverable = %#v, want true", diagnostic["recoverable"])
			}
		})
	}
}

func TestCodexStderrDiagnosticLeavesUnknownAndFatalLinesUnclassified(t *testing.T) {
	for _, line := range []string{
		"2026-10-03T15:27:45.110778Z ERROR rmcp::transport::worker: worker quit with fatal: HTTP 500",
		// A timeout anywhere but the catalog refresh can be the turn's own failure.
		"2026-10-28T15:13:07.112233Z ERROR codex_core::codex: stream error: request timed out",
		"2026-10-03T15:28:00Z ERROR codex_core: turn failed",
		"",
	} {
		if diagnostic, ok := codexStderrDiagnostic(line); ok || diagnostic != nil {
			t.Errorf("line was classified unexpectedly: %q => %#v, %v", line, diagnostic, ok)
		}
	}
}
