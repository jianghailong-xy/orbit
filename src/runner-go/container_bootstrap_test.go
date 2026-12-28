//go:build linux

package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"

	"golang.org/x/sys/unix"
)

const (
	containerTestRunnerID       = "0b6f5f6e-6f0a-4c5e-9b9e-2a3c4d5e6f70"
	containerTestPodUID         = "7c1d2e3f-4a5b-4c6d-8e9f-0a1b2c3d4e5f"
	containerTestMiddlePodUID   = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d"
	containerTestConversationID = "4f1c2b8e-0d3a-4e5f-9a6b-7c8d9e0f1a2b"
)

type containerFixture struct {
	t                       *testing.T
	b                       *containerBootstrap
	scratch                 string
	tokenPath               string
	bootstrapDir            string
	env                     map[string]string
	stdout                  bytes.Buffer
	stderr                  bytes.Buffer
	registerCalls           int
	lastRegisterArgv        []string
	lastRegisterEnv         map[string]string
	registerErr             error
	registerWriteConfig     bool
	registerHook            func()
	handoffCalls            int
	lastHandoffEnv          map[string]string
	handoffCheckLockHeld    bool
	handoffSawLockContended bool
}

func newContainerFixture(t *testing.T) *containerFixture {
	t.Helper()
	oldUmask := unix.Umask(0o077)
	t.Cleanup(func() { unix.Umask(oldUmask) })

	scratch := t.TempDir()
	root := filepath.Join(scratch, "volume")
	if err := os.Mkdir(root, 0o700); err != nil {
		t.Fatal(err)
	}
	tokenPath := filepath.Join(scratch, "enrollment-token")
	if err := os.WriteFile(tokenPath, []byte("fixture-enrollment-token\n"), 0o400); err != nil {
		t.Fatal(err)
	}

	f := &containerFixture{
		t:                   t,
		scratch:             scratch,
		tokenPath:           tokenPath,
		registerWriteConfig: true,
		env: map[string]string{
			"PATH":                               "/usr/bin:/bin",
			"ORBIT_RUNNER_SERVER_URL":            "https://control.example.test",
			"ORBIT_RUNNER_NAME":                  "isolated-fixture",
			"ORBIT_RUNNER_MAX_CONCURRENT":        "1",
			"ORBIT_RUNNER_ENROLLMENT_TOKEN_FILE": tokenPath,
			"ORBIT_SESSION_ID":                   "must-not-reach-runner",
			"ORBIT_SERVICE_TOKEN":                "must-not-reach-runner",
			"KUBECONFIG":                         "/must-not-reach-runner",
			"DOCKER_HOST":                        "unix:///must-not-reach-runner",
		},
	}

	b := defaultContainerBootstrap()
	b.root = root
	b.uid = os.Geteuid()
	b.gid = os.Getegid()
	b.stdout = &f.stdout
	b.stderr = &f.stderr
	b.requireMountFn = func() error { return nil }
	b.environ = func() []string { return envMapToSlice(f.env) }
	b.lookupEnv = func(key string) (string, bool) {
		v, ok := f.env[key]
		return v, ok
	}
	b.runRegister = f.fakeRegister
	b.handoff = f.fakeHandoff
	f.b = b
	return f
}

func (f *containerFixture) orbitDir() string {
	_, orbit, _ := f.b.paths()
	return orbit
}

func (f *containerFixture) configPath() string {
	return filepath.Join(f.orbitDir(), "config.json")
}

func (f *containerFixture) writeConfig(changes map[string]any) {
	f.t.Helper()
	if err := f.b.prepare(false); err != nil {
		f.t.Fatalf("prepare: %v", err)
	}
	_, _, workspace := f.b.paths()
	cfg := map[string]any{
		"serverUrl":          "https://control.example.test",
		"runnerId":           "fixture-runner-id",
		"runnerToken":        "fixture-runner-secret",
		"name":               "isolated-fixture",
		"maxConcurrent":      1,
		"workDir":            workspace,
		"autoInstallEngines": false,
	}
	for k, v := range changes {
		cfg[k] = v
	}
	raw, err := json.Marshal(cfg)
	if err != nil {
		f.t.Fatal(err)
	}
	if err := os.WriteFile(f.configPath(), raw, 0o600); err != nil {
		f.t.Fatal(err)
	}
	if err := os.Chmod(f.configPath(), 0o600); err != nil {
		f.t.Fatal(err)
	}
}

func (f *containerFixture) fakeRegister(argv []string, env map[string]string) error {
	f.registerCalls++
	f.lastRegisterArgv = slices.Clone(argv)
	f.lastRegisterEnv = env
	if len(argv) < 2 || argv[0] != "/usr/local/bin/orbit" || argv[1] != "register" {
		f.t.Fatalf("unexpected register argv: %v", argv)
	}
	if !slices.Contains(argv, "--no-service") || !slices.Contains(argv, "--no-auto-install-engines") {
		f.t.Fatalf("register argv missing required flags: %v", argv)
	}
	pending := filepath.Join(f.orbitDir(), "registration-pending.json")
	info, err := os.Stat(pending)
	if err != nil {
		f.t.Fatalf("expected registration-pending.json before enrollment: %v", err)
	}
	if info.Mode().Perm() != 0o600 {
		f.t.Fatalf("registration-pending.json mode = %#o, want 0600", info.Mode().Perm())
	}
	if _, has := env["ORBIT_RUNNER_ENROLLMENT_TOKEN_FILE"]; has {
		f.t.Fatalf("enrollment token file env leaked into register child")
	}
	if f.registerHook != nil {
		f.registerHook()
	}
	if f.registerWriteConfig {
		f.writeConfig(nil)
	}
	return f.registerErr
}

func (f *containerFixture) fakeHandoff(env map[string]string) error {
	// What a wake leaves the runner's start to write on the volume first (managedStartRecord), written as it would be. A
	// runner that cannot exits there (recordManagedStart): for the tests below, the container stopped before it ran.
	if record := managedStartRecord.write; record != nil {
		managedStartRecord.token, managedStartRecord.write = "", nil
		if err := record(); err != nil {
			return err
		}
	}
	f.handoffCalls++
	f.lastHandoffEnv = env
	if f.handoffCheckLockHeld {
		lockPath := filepath.Join(f.orbitDir(), "container.lock")
		fd, err := unix.Open(lockPath, unix.O_RDWR|unix.O_NOFOLLOW|unix.O_CLOEXEC, 0o600)
		if err != nil {
			f.t.Fatalf("open container.lock during handoff: %v", err)
		}
		defer unix.Close(fd)
		if err := unix.Flock(fd, unix.LOCK_EX|unix.LOCK_NB); err != nil {
			f.handoffSawLockContended = true
		}
	}
	return nil
}

func (f *containerFixture) start() map[string]string {
	f.t.Helper()
	before := f.handoffCalls
	if err := f.b.dispatch([]string{"run"}); err != nil {
		f.t.Fatalf("run failed: %v", err)
	}
	if f.handoffCalls != before+1 {
		f.t.Fatalf("handoffCalls = %d, want %d", f.handoffCalls, before+1)
	}
	env := f.lastHandoffEnv
	home, orbit, _ := f.b.paths()
	for k, want := range map[string]string{
		"HOME":                   home,
		"ORBIT_HOME":             orbit,
		"CODEX_HOME":             filepath.Join(home, ".codex"),
		"CLAUDE_CONFIG_DIR":      filepath.Join(home, ".claude"),
		"ORBIT_NO_SELFUPDATE":    "1",
		"ORBIT_NO_ENGINE_UPDATE": "1",
		"ORBIT_ENGINE_STORE":     "/opt/orbit-engines",
	} {
		if env[k] != want {
			f.t.Fatalf("handoff env[%s] = %q, want %q", k, env[k], want)
		}
	}
	for k := range env {
		if strings.HasPrefix(k, "ORBIT_RUNNER_") {
			f.t.Fatalf("handoff env leaked %s", k)
		}
	}
	for _, forbidden := range []string{"ORBIT_SESSION_ID", "ORBIT_SERVICE_TOKEN", "KUBECONFIG", "DOCKER_HOST"} {
		if _, exists := env[forbidden]; exists {
			f.t.Fatalf("handoff env leaked %s", forbidden)
		}
	}
	return env
}

func (f *containerFixture) assertRefused() error {
	f.t.Helper()
	regBefore := f.registerCalls
	hoBefore := f.handoffCalls
	err := f.b.dispatch([]string{"run"})
	if err == nil {
		f.t.Fatalf("expected run to be refused, but it succeeded")
	}
	if f.registerCalls != regBefore {
		f.t.Fatalf("register was called on refused run")
	}
	if f.handoffCalls != hoBefore {
		f.t.Fatalf("handoff was called on refused run")
	}
	return err
}

func (f *containerFixture) readJSONMap(path string) map[string]any {
	f.t.Helper()
	data, err := os.ReadFile(path)
	if err != nil {
		f.t.Fatalf("read %s: %v", path, err)
	}
	obj, err := decodeJSONObject(data, path)
	if err != nil {
		f.t.Fatalf("decode %s: %v", path, err)
	}
	return obj
}

func (f *containerFixture) setupManaged() {
	f.t.Helper()
	f.bootstrapDir = filepath.Join(f.scratch, "orbit-bootstrap")
	if err := os.MkdirAll(f.bootstrapDir, 0o700); err != nil {
		f.t.Fatal(err)
	}
	f.issueManaged(1, "generation-1-credential")
	delete(f.env, "ORBIT_RUNNER_ENROLLMENT_TOKEN_FILE")
	f.env["ORBIT_RUNNER_NAME"] = "Orbit Cloud"
	f.env["ORBIT_RUNNER_EXPECTED_ID"] = containerTestRunnerID
	f.env["ORBIT_RUNNER_CREDENTIAL_FILE"] = filepath.Join(f.bootstrapDir, "token")
	f.env["ORBIT_MANAGED_RUNNER_GENERATION"] = "1"
	f.env["ORBIT_MANAGED_RUNNER_POD_UID"] = containerTestPodUID
}

func (f *containerFixture) issueManaged(generation int, credential string) {
	f.t.Helper()
	writeRO := func(name, val string) {
		p := filepath.Join(f.bootstrapDir, name)
		_ = os.Chmod(p, 0o600)
		if err := os.WriteFile(p, []byte(val), 0o444); err != nil {
			f.t.Fatal(err)
		}
		if err := os.Chmod(p, 0o444); err != nil {
			f.t.Fatal(err)
		}
	}
	writeRO("token", credential)
	writeRO("generation", stringFromInt(generation))
}

func (f *containerFixture) writeInstanceFile(generation any, instanceUID any, runnerID string, extra map[string]any) {
	f.t.Helper()
	obj := map[string]any{
		"runnerId":    runnerID,
		"generation":  generation,
		"instanceUid": instanceUID,
	}
	for k, v := range extra {
		obj[k] = v
	}
	raw, err := json.Marshal(obj)
	if err != nil {
		f.t.Fatal(err)
	}
	p := filepath.Join(f.bootstrapDir, "instance.json")
	_ = os.Chmod(p, 0o600)
	if err := os.WriteFile(p, raw, 0o444); err != nil {
		f.t.Fatal(err)
	}
	if err := os.Chmod(p, 0o444); err != nil {
		f.t.Fatal(err)
	}
}

func stringFromInt(n int) string {
	b, _ := json.Marshal(n)
	return string(b)
}

func TestContainerFirstStartRegistersOnceAndHandsOff(t *testing.T) {
	f := newContainerFixture(t)
	f.handoffCheckLockHeld = true
	f.start()
	if f.registerCalls != 1 {
		t.Fatalf("registerCalls = %d, want 1", f.registerCalls)
	}
	if !f.handoffSawLockContended {
		t.Fatalf("expected container.lock to be exclusively held during handoff")
	}
	if pathExistsOrSymlink(filepath.Join(f.orbitDir(), "registration-pending.json")) {
		t.Fatalf("registration-pending.json should be removed after successful run")
	}
	marker := f.readJSONMap(filepath.Join(f.orbitDir(), "container-identity.json"))
	if ver, ok := jsonExactInt(marker["layoutVersion"]); !ok || ver != 1 {
		t.Fatalf("layoutVersion = %v, want 1", marker["layoutVersion"])
	}
	if marker["runnerId"] != "fixture-runner-id" {
		t.Fatalf("runnerId = %v, want fixture-runner-id", marker["runnerId"])
	}
}

func TestContainerInheritedPathCannotShadowBootstrapOrRuntime(t *testing.T) {
	f := newContainerFixture(t)
	malicious := filepath.Join(f.scratch, "malicious-bin")
	if err := os.Mkdir(malicious, 0o700); err != nil {
		t.Fatal(err)
	}
	f.env["PATH"] = malicious
	env := f.start()
	parts := strings.Split(env["PATH"], ":")
	wantPrefix := []string{"/usr/local/go/bin", "/usr/local/bin", "/usr/bin", "/bin"}
	if len(parts) < 7 || !slices.Equal(parts[:4], wantPrefix) {
		t.Fatalf("PATH prefix = %v, want %v", parts, wantPrefix)
	}
	if slices.Contains(parts, malicious) {
		t.Fatalf("malicious dir leaked into PATH: %v", parts)
	}
	home, _, _ := f.b.paths()
	for _, rel := range []string{".local/bin", ".opencode/bin", ".kimi-code/bin"} {
		idx := slices.Index(parts, filepath.Join(home, rel))
		if idx <= 3 {
			t.Fatalf("%s at index %d in PATH %v, want > 3", rel, idx, parts)
		}
	}
}

func TestContainerRebuildPreservesIdentityAndStateBytes(t *testing.T) {
	f := newContainerFixture(t)
	f.start()
	retained := []string{f.configPath(), filepath.Join(f.orbitDir(), "container-identity.json")}
	for _, rel := range []string{
		".orbit/runs/session/meta.json",
		".orbit/worktrees/session/work.txt",
		".orbit/uploads/session/attachment.bin",
		".orbit/codex-state/partition/state.sqlite",
		".codex/sessions/session.jsonl",
		".claude/projects/session.jsonl",
		"orbit-repos/default/project.txt",
	} {
		p := filepath.Join(f.b.root, rel)
		if err := os.MkdirAll(filepath.Dir(p), 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte("fixture-state:"+rel), 0o600); err != nil {
			t.Fatal(err)
		}
		retained = append(retained, p)
	}
	before := map[string][]byte{}
	for _, p := range retained {
		data, err := os.ReadFile(p)
		if err != nil {
			t.Fatal(err)
		}
		before[p] = data
	}
	delete(f.env, "ORBIT_RUNNER_ENROLLMENT_TOKEN_FILE")
	delete(f.env, "ORBIT_RUNNER_NAME")
	delete(f.env, "ORBIT_RUNNER_MAX_CONCURRENT")
	f.env["ORBIT_RUNNER_EXPECTED_ID"] = "fixture-runner-id"
	f.start()
	if f.registerCalls != 1 {
		t.Fatalf("registerCalls = %d, want 1 (no re-enrollment)", f.registerCalls)
	}
	for _, p := range retained {
		after, err := os.ReadFile(p)
		if err != nil {
			t.Fatal(err)
		}
		if !bytes.Equal(before[p], after) {
			t.Fatalf("state changed for %s", p)
		}
	}
}

func TestContainerCheckReadsIdentityWithoutMutationOrStart(t *testing.T) {
	f := newContainerFixture(t)
	f.writeConfig(nil)
	before, err := os.ReadFile(f.configPath())
	if err != nil {
		t.Fatal(err)
	}
	if err := f.b.dispatch([]string{"check"}); err != nil {
		t.Fatalf("check failed: %v", err)
	}
	var got containerIdentity
	if err := json.Unmarshal(f.stdout.Bytes(), &got); err != nil {
		t.Fatalf("parse check stdout %q: %v", f.stdout.String(), err)
	}
	if got.RunnerID != "fixture-runner-id" || got.LayoutVersion != 1 {
		t.Fatalf("unexpected identity: %+v", got)
	}
	after, _ := os.ReadFile(f.configPath())
	if !bytes.Equal(before, after) {
		t.Fatalf("check mutated config.json")
	}
	if f.registerCalls != 0 || f.handoffCalls != 0 {
		t.Fatalf("check invoked register/handoff")
	}
}

func TestContainerEnrollmentValidationAndGuards(t *testing.T) {
	t.Run("absent token", func(t *testing.T) {
		f := newContainerFixture(t)
		delete(f.env, "ORBIT_RUNNER_ENROLLMENT_TOKEN_FILE")
		f.assertRefused()
		if pathExistsOrSymlink(filepath.Join(f.orbitDir(), "registration-pending.json")) {
			t.Fatalf("pending marker should not exist")
		}
	})
	t.Run("empty token", func(t *testing.T) {
		f := newContainerFixture(t)
		_ = os.Chmod(f.tokenPath, 0o600)
		_ = os.WriteFile(f.tokenPath, []byte("\n"), 0o400)
		f.assertRefused()
	})
	t.Run("bad name or concurrency", func(t *testing.T) {
		for _, tc := range [][2]string{
			{"ORBIT_RUNNER_NAME", ""},
			{"ORBIT_RUNNER_MAX_CONCURRENT", "0"},
			{"ORBIT_RUNNER_MAX_CONCURRENT", "garbage"},
		} {
			f := newContainerFixture(t)
			f.env[tc[0]] = tc[1]
			f.assertRefused()
		}
	})
	t.Run("explicit approved server required", func(t *testing.T) {
		for _, bad := range []string{
			"",
			"http://unapproved.example.test",
			"https://user:password@example.test",
			"https://example.test/?token=secret",
			"https://example.test/#frag",
		} {
			f := newContainerFixture(t)
			f.env["ORBIT_RUNNER_SERVER_URL"] = bad
			f.assertRefused()
		}
		f := newContainerFixture(t)
		f.writeConfig(nil)
		delete(f.env, "ORBIT_RUNNER_SERVER_URL")
		f.assertRefused()
	})
	t.Run("corrupt retained config not replaced", func(t *testing.T) {
		f := newContainerFixture(t)
		_ = f.b.prepare(false)
		_ = os.WriteFile(f.configPath(), []byte("{corrupt"), 0o600)
		f.assertRefused()
		data, _ := os.ReadFile(f.configPath())
		if string(data) != "{corrupt" {
			t.Fatalf("corrupt config was overwritten: %q", string(data))
		}
	})
	t.Run("incompatible config refused", func(t *testing.T) {
		for _, changes := range []map[string]any{
			{"runnerToken": ""},
			{"runnerId": ""},
			{"runnerId": 10},
			{"workDir": "/different/absolute/path"},
			{"autoInstallEngines": true},
			{"serverUrl": "https://different.example.test"},
		} {
			f := newContainerFixture(t)
			f.writeConfig(changes)
			f.assertRefused()
		}
	})
	t.Run("wrong expected runner id refused with uuid hint", func(t *testing.T) {
		f := newContainerFixture(t)
		f.writeConfig(nil)
		f.env["ORBIT_RUNNER_EXPECTED_ID"] = "other-user-runner"
		err := f.assertRefused()
		if !strings.Contains(err.Error(), "retained runner ID does not match the expected user's volume") {
			t.Fatalf("unexpected error: %v", err)
		}
	})
	t.Run("wrong retained volume marker refused", func(t *testing.T) {
		f := newContainerFixture(t)
		f.writeConfig(nil)
		if err := f.b.durableJSON(filepath.Join(f.orbitDir(), "container-identity.json"), map[string]any{"runnerId": "other-user-runner"}); err != nil {
			t.Fatal(err)
		}
		f.assertRefused()
	})
}

func TestContainerMissingConfigWithRetainedDataRefused(t *testing.T) {
	cases := []struct {
		name  string
		setup func(f *containerFixture)
	}{
		{"runs data", func(f *containerFixture) {
			_ = os.WriteFile(filepath.Join(f.orbitDir(), "runs", "existing-session.json"), []byte("retained"), 0o600)
		}},
		{"codex history", func(f *containerFixture) {
			_ = os.WriteFile(filepath.Join(f.b.root, ".codex", "session.jsonl"), []byte("retained"), 0o600)
		}},
		{"orbit-repos child", func(f *containerFixture) {
			_ = os.MkdirAll(filepath.Join(f.b.root, "orbit-repos", "existing-repository"), 0o700)
		}},
		{"unknown home dir", func(f *containerFixture) {
			_ = os.MkdirAll(filepath.Join(f.b.root, "existing-project"), 0o700)
		}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			f := newContainerFixture(t)
			_ = f.b.prepare(false)
			tc.setup(f)
			f.assertRefused()
		})
	}

	t.Run("ext4 lost+found and .orbit-tmp allowed on fresh volume", func(t *testing.T) {
		f := newContainerFixture(t)
		_ = f.b.prepare(false)
		_ = os.Mkdir(filepath.Join(f.b.root, "lost+found"), 0o700)
		_ = os.Mkdir(filepath.Join(f.b.root, containerTmpName), 0o700)
		f.start()
		if f.registerCalls != 1 {
			t.Fatalf("registerCalls = %d, want 1", f.registerCalls)
		}
		if pathExistsOrSymlink(filepath.Join(f.b.root, "orbit-repos")) {
			t.Fatalf("fresh volume should not create orbit-repos")
		}
		var st unix.Stat_t
		if err := unix.Lstat(filepath.Join(f.b.root, containerTmpName), &st); err != nil {
			t.Fatal(err)
		}
		if (st.Mode & 0o7777) != 0o1777 {
			t.Fatalf(".orbit-tmp mode = %#o, want 01777", st.Mode&0o7777)
		}
	})
}

func TestContainerUncertainRegistrationAndReconciliation(t *testing.T) {
	t.Run("failed enrollment never repeated", func(t *testing.T) {
		f := newContainerFixture(t)
		f.registerWriteConfig = false
		f.registerErr = errors.New("enrollment failed; reconcile the persisted attempt before retrying")
		if err := f.b.dispatch([]string{"run"}); err == nil {
			t.Fatalf("expected error")
		}
		if !pathExistsOrSymlink(filepath.Join(f.orbitDir(), "registration-pending.json")) {
			t.Fatalf("expected registration-pending.json to persist")
		}
		f.assertRefused()
	})
	t.Run("success exit without config leaves pending", func(t *testing.T) {
		f := newContainerFixture(t)
		f.registerWriteConfig = false
		if err := f.b.dispatch([]string{"run"}); err == nil {
			t.Fatalf("expected error when config missing after register")
		}
		if !pathExistsOrSymlink(filepath.Join(f.orbitDir(), "registration-pending.json")) {
			t.Fatalf("expected registration-pending.json to persist")
		}
		f.assertRefused()
	})
	t.Run("populated config reconciles pending", func(t *testing.T) {
		f := newContainerFixture(t)
		f.writeConfig(nil)
		if err := f.b.durableJSON(filepath.Join(f.orbitDir(), "registration-pending.json"), map[string]string{"name": "old"}); err != nil {
			t.Fatal(err)
		}
		before, _ := os.ReadFile(f.configPath())
		f.start()
		if f.registerCalls != 0 {
			t.Fatalf("should not re-register")
		}
		after, _ := os.ReadFile(f.configPath())
		if !bytes.Equal(before, after) {
			t.Fatalf("config changed during reconciliation")
		}
		if pathExistsOrSymlink(filepath.Join(f.orbitDir(), "registration-pending.json")) {
			t.Fatalf("registration-pending.json should be removed")
		}
	})
	t.Run("signal during enrollment forwarded and returns 128+sig", func(t *testing.T) {
		f := newContainerFixture(t)
		// Real subprocess sleeping until SIGTERM, verifying defaultRunRegister forwards signal immediately.
		marker := filepath.Join(f.scratch, "fake-orbit-ready")
		f.env["ENROLLMENT_TEST_MARKER"] = marker
		script := filepath.Join(f.scratch, "fake-orbit.sh")
		if err := os.WriteFile(script, []byte("#!/bin/sh\n: > \"$ENROLLMENT_TEST_MARKER\"\nexec sleep 30\n"), 0o700); err != nil {
			t.Fatal(err)
		}
		f.b.orbitBin = script
		f.b.runRegister = f.b.defaultRunRegister
		stop := make(chan struct{})
		var signalSent sync.WaitGroup
		signalSent.Add(1)
		go func() {
			defer signalSent.Done()
			deadline := time.Now().Add(30 * time.Second)
			for {
				if _, err := os.Stat(marker); err == nil {
					break
				}
				if time.Now().After(deadline) {
					return
				}
				select {
				case <-stop:
					return
				case <-time.After(10 * time.Millisecond):
				}
			}
			select {
			case <-stop:
				return
			default:
			}
			_ = syscall.Kill(os.Getpid(), syscall.SIGTERM)
		}()
		defer func() {
			close(stop)
			signalSent.Wait()
		}()
		err := f.b.dispatch([]string{"run"})
		var exitErr *containerExitError
		if !errors.As(err, &exitErr) || exitErr.code != 128+int(unix.SIGTERM) {
			t.Fatalf("err = %v, want containerExitError(%d)", err, 128+int(unix.SIGTERM))
		}
		if !pathExistsOrSymlink(filepath.Join(f.orbitDir(), "registration-pending.json")) {
			t.Fatalf("expected registration-pending.json to persist on signal")
		}
		if f.handoffCalls != 0 {
			t.Fatalf("handoff must not run after signaled enrollment")
		}
	})
}

func TestContainerPermissionsSymlinksMountAndLock(t *testing.T) {
	t.Run("insecure directories and config hardened", func(t *testing.T) {
		f := newContainerFixture(t)
		f.writeConfig(nil)
		_ = os.Chmod(f.orbitDir(), 0o755)
		_ = os.Chmod(f.configPath(), 0o644)
		f.start()
		if info, _ := os.Stat(f.orbitDir()); info.Mode().Perm() != 0o700 {
			t.Fatalf(".orbit mode = %#o, want 0700", info.Mode().Perm())
		}
		if info, _ := os.Stat(f.configPath()); info.Mode().Perm() != 0o600 {
			t.Fatalf("config.json mode = %#o, want 0600", info.Mode().Perm())
		}
	})
	t.Run("symlink directory refused without touching target", func(t *testing.T) {
		f := newContainerFixture(t)
		_ = f.b.prepare(false)
		outside := filepath.Join(f.scratch, "outside")
		_ = os.Mkdir(outside, 0o755)
		_ = os.Chmod(outside, 0o755)
		uploads := filepath.Join(f.orbitDir(), "uploads")
		_ = os.Remove(uploads)
		_ = os.Symlink(outside, uploads)
		f.assertRefused()
		if info, _ := os.Stat(outside); info.Mode().Perm() != 0o755 {
			t.Fatalf("outside mode modified: %#o", info.Mode().Perm())
		}
	})
	t.Run("symlink config refused without touching target", func(t *testing.T) {
		f := newContainerFixture(t)
		_ = f.b.prepare(false)
		outside := filepath.Join(f.scratch, "outside-config")
		_ = os.WriteFile(outside, []byte("outside-private-data"), 0o644)
		_ = os.Chmod(outside, 0o644)
		_ = os.Symlink(outside, f.configPath())
		f.assertRefused()
		if data, _ := os.ReadFile(outside); string(data) != "outside-private-data" {
			t.Fatalf("outside config modified")
		}
		if info, _ := os.Stat(outside); info.Mode().Perm() != 0o644 {
			t.Fatalf("outside config mode modified: %#o", info.Mode().Perm())
		}
	})
	t.Run("symlink container.lock refused by O_NOFOLLOW", func(t *testing.T) {
		f := newContainerFixture(t)
		_ = f.b.prepare(false)
		outside := filepath.Join(f.scratch, "outside-lock")
		_ = os.WriteFile(outside, []byte("x"), 0o644)
		_ = os.Symlink(outside, filepath.Join(f.orbitDir(), "container.lock"))
		if _, err := f.b.lockVolume(""); err == nil {
			t.Fatalf("expected O_NOFOLLOW to refuse symlink lock")
		}
		f.assertRefused()
	})
	t.Run("competing local runner refused before enrollment", func(t *testing.T) {
		f := newContainerFixture(t)
		_ = f.b.prepare(false)
		lockFd, err := f.b.lockVolume("")
		if err != nil {
			t.Fatal(err)
		}
		defer unix.Close(lockFd)
		f.assertRefused()
	})
	t.Run("runtime rejects wrong uid", func(t *testing.T) {
		f := newContainerFixture(t)
		f.b.uid = containerDefaultUID
		f.b.gid = containerDefaultGID
		f.b.geteuid = func() int { return 0 }
		f.assertRefused()
	})
	t.Run("unmounted root rejected via mountinfo", func(t *testing.T) {
		f := newContainerFixture(t)
		mountinfo := filepath.Join(f.scratch, "mountinfo")
		_ = os.WriteFile(mountinfo, []byte("22 1 8:1 / / rw,relatime - ext4 /dev/sda1 rw\n"), 0o600)
		f.b.mountinfoPath = mountinfo
		f.b.requireMountFn = f.b.defaultRequireMount
		f.assertRefused()

		// Once mountinfo lists f.b.root in field 4, requireMount succeeds.
		_ = os.WriteFile(mountinfo, []byte("22 1 8:1 / "+f.b.root+" rw,relatime - ext4 /dev/sda1 rw\n"), 0o600)
		if err := f.b.requireMount(); err != nil {
			t.Fatalf("expected mountinfo match to pass: %v", err)
		}
	})
	t.Run("verifyTmp rejects symlink or non-dir or foreign 0700 dir without init-volume", func(t *testing.T) {
		f := newContainerFixture(t)
		f.writeConfig(nil)
		tmp := filepath.Join(f.b.root, containerTmpName)
		target := filepath.Join(f.scratch, "elsewhere")
		_ = os.Mkdir(target, 0o700)
		_ = os.Symlink(target, tmp)
		f.assertRefused()
		_ = os.Remove(tmp)

		_ = os.WriteFile(tmp, []byte("file"), 0o600)
		f.assertRefused()
		_ = os.Remove(tmp)

		// Simulate root-owned 0700 .orbit-tmp created by kubelet without init-volume:
		// our real UID owns the dir, so test with b.uid != real UID for verifyTmp directly.
		_ = os.Mkdir(tmp, 0o700)
		_ = os.Chmod(tmp, 0o700)
		origUID := f.b.uid
		f.b.uid = origUID + 1
		if err := f.b.verifyTmp(); err == nil {
			t.Fatalf("expected verifyTmp to fail on foreign-owned 0700 .orbit-tmp")
		}
		// Once mode is 01777 (as left by init-volume), foreign-owned .orbit-tmp passes!
		_ = unix.Chmod(tmp, 0o1777)
		if err := f.b.verifyTmp(); err != nil {
			t.Fatalf("expected foreign-owned 01777 .orbit-tmp to pass verifyTmp: %v", err)
		}
		f.b.uid = origUID
	})
	t.Run("usage error on invalid subcommand", func(t *testing.T) {
		f := newContainerFixture(t)
		for _, args := range [][]string{{}, {"bogus"}, {"run", "extra"}} {
			if err := f.b.dispatch(args); err == nil || !strings.Contains(err.Error(), "usage: orbit-container") {
				t.Fatalf("dispatch(%v) = %v, want usage error", args, err)
			}
		}
	})
}

func TestContainerInitVolume(t *testing.T) {
	if os.Geteuid() != 0 {
		t.Skip("init-volume tests require root")
	}
	t.Run("hardens known layout only not user children", func(t *testing.T) {
		f := newContainerFixture(t)
		_ = f.b.prepare(false)
		child := filepath.Join(f.b.root, "user-file")
		_ = os.WriteFile(child, []byte("unchanged"), 0o644)
		_ = os.Chmod(child, 0o644)
		if err := f.b.dispatch([]string{"init-volume"}); err != nil {
			t.Fatalf("init-volume: %v", err)
		}
		data, _ := os.ReadFile(child)
		if string(data) != "unchanged" {
			t.Fatalf("user child modified")
		}
		if info, _ := os.Stat(child); info.Mode().Perm() != 0o644 {
			t.Fatalf("user child mode = %#o, want 0644", info.Mode().Perm())
		}
		if f.registerCalls != 0 || f.handoffCalls != 0 {
			t.Fatalf("init-volume must not register or handoff")
		}
	})
	t.Run("opens .orbit-tmp to 01777", func(t *testing.T) {
		f := newContainerFixture(t)
		tmp := filepath.Join(f.b.root, containerTmpName)
		_ = os.Mkdir(tmp, 0o700)
		if err := f.b.dispatch([]string{"init-volume"}); err != nil {
			t.Fatal(err)
		}
		var st unix.Stat_t
		if err := unix.Lstat(tmp, &st); err != nil {
			t.Fatal(err)
		}
		if (st.Mode & 0o7777) != 0o1777 {
			t.Fatalf(".orbit-tmp mode = %#o, want 01777", st.Mode&0o7777)
		}
	})
	t.Run("replaces symlink at .orbit-tmp without touching target", func(t *testing.T) {
		f := newContainerFixture(t)
		target := filepath.Join(f.b.root, "elsewhere")
		_ = os.Mkdir(target, 0o700)
		_ = os.Chmod(target, 0o700)
		tmp := filepath.Join(f.b.root, containerTmpName)
		_ = os.Symlink(target, tmp)
		if err := f.b.dispatch([]string{"init-volume"}); err != nil {
			t.Fatal(err)
		}
		if !isRealDir(tmp) {
			t.Fatalf(".orbit-tmp should be a real dir")
		}
		var st, tst unix.Stat_t
		_ = unix.Lstat(tmp, &st)
		_ = unix.Lstat(target, &tst)
		if (st.Mode & 0o7777) != 0o1777 {
			t.Fatalf(".orbit-tmp mode = %#o, want 01777", st.Mode&0o7777)
		}
		if (tst.Mode & 0o7777) != 0o700 {
			t.Fatalf("target mode = %#o, want 0700", tst.Mode&0o7777)
		}
	})
	t.Run("absent .orbit-tmp left absent", func(t *testing.T) {
		f := newContainerFixture(t)
		if err := f.b.dispatch([]string{"init-volume"}); err != nil {
			t.Fatal(err)
		}
		if pathExistsOrSymlink(filepath.Join(f.b.root, containerTmpName)) {
			t.Fatalf("absent .orbit-tmp should stay absent")
		}
	})
}

func TestContainerLegacyWorkDir(t *testing.T) {
	setupLegacy := func(f *containerFixture, legacyDir, project string) {
		_ = f.b.prepare(false)
		_ = os.MkdirAll(legacyDir, 0o700)
		if project != "" {
			_ = os.WriteFile(filepath.Join(legacyDir, project), []byte("somebody's work"), 0o600)
		}
		f.writeConfig(map[string]any{"workDir": legacyDir})
		_ = f.b.durableJSON(filepath.Join(f.orbitDir(), "container-identity.json"), containerIdentity{
			LayoutVersion: 1,
			RunnerID:      "fixture-runner-id",
			ServerURL:     "https://control.example.test",
			WorkDir:       legacyDir,
		})
		delete(f.env, "ORBIT_RUNNER_ENROLLMENT_TOKEN_FILE")
	}

	t.Run("fresh volume names home and makes no orbit-repos", func(t *testing.T) {
		f := newContainerFixture(t)
		f.start()
		home, _, workspace := f.b.paths()
		if workspace != home {
			t.Fatalf("workspace = %q, want %q", workspace, home)
		}
		if pathExistsOrSymlink(filepath.Join(home, "orbit-repos")) {
			t.Fatalf("fresh volume should not create orbit-repos")
		}
		idx := slices.Index(f.lastRegisterArgv, "--workdir")
		if idx < 0 || f.lastRegisterArgv[idx+1] != home {
			t.Fatalf("register --workdir = %v, want %s", f.lastRegisterArgv, home)
		}
	})
	t.Run("earlier default volume moves to home and removes empty default", func(t *testing.T) {
		f := newContainerFixture(t)
		oldDefault, repos := f.b.legacyWorkdirs()
		setupLegacy(f, oldDefault, "")
		f.start()
		if f.registerCalls != 0 {
			t.Fatalf("should not enroll")
		}
		if f.readJSONMap(f.configPath())["workDir"] != f.b.root {
			t.Fatalf("config workDir not updated to home")
		}
		if f.readJSONMap(filepath.Join(f.orbitDir(), "container-identity.json"))["workDir"] != f.b.root {
			t.Fatalf("identity workDir not updated to home")
		}
		if pathExistsOrSymlink(oldDefault) {
			t.Fatalf("empty orbit-repos/default should be removed")
		}
		if !isRealDir(repos) {
			t.Fatalf("orbit-repos should remain")
		}
		f.start()
		if f.registerCalls != 0 {
			t.Fatalf("second start should not enroll")
		}
	})
	t.Run("earlier repos volume moves to home and keeps files", func(t *testing.T) {
		f := newContainerFixture(t)
		_, repos := f.b.legacyWorkdirs()
		setupLegacy(f, repos, "notes.txt")
		f.start()
		if data, _ := os.ReadFile(filepath.Join(repos, "notes.txt")); string(data) != "somebody's work" {
			t.Fatalf("notes.txt lost")
		}
		if f.readJSONMap(f.configPath())["workDir"] != f.b.root {
			t.Fatalf("config workDir not updated")
		}
	})
	t.Run("non-empty default folder stays", func(t *testing.T) {
		f := newContainerFixture(t)
		oldDefault, _ := f.b.legacyWorkdirs()
		setupLegacy(f, oldDefault, "notes.txt")
		f.start()
		if data, _ := os.ReadFile(filepath.Join(oldDefault, "notes.txt")); string(data) != "somebody's work" {
			t.Fatalf("default project lost")
		}
		if f.readJSONMap(f.configPath())["workDir"] != f.b.root {
			t.Fatalf("config workDir not updated")
		}
	})
	t.Run("check reads earlier volume without changing it", func(t *testing.T) {
		f := newContainerFixture(t)
		oldDefault, _ := f.b.legacyWorkdirs()
		setupLegacy(f, oldDefault, "")
		before, _ := os.ReadFile(f.configPath())
		if err := f.b.dispatch([]string{"check"}); err != nil {
			t.Fatal(err)
		}
		var got containerIdentity
		_ = json.Unmarshal(f.stdout.Bytes(), &got)
		if got.WorkDir != f.b.root {
			t.Fatalf("check workDir = %q, want %q", got.WorkDir, f.b.root)
		}
		after, _ := os.ReadFile(f.configPath())
		if !bytes.Equal(before, after) || !isRealDir(oldDefault) {
			t.Fatalf("check mutated legacy volume")
		}
	})
	t.Run("first start treats empty legacy dirs as unused", func(t *testing.T) {
		f := newContainerFixture(t)
		_ = f.b.prepare(false)
		oldDefault, _ := f.b.legacyWorkdirs()
		_ = os.MkdirAll(oldDefault, 0o700)
		f.start()
		if f.registerCalls != 1 || pathExistsOrSymlink(oldDefault) {
			t.Fatalf("expected registration and empty default removal")
		}
	})
}

func TestContainerManagedBootstrap(t *testing.T) {
	t.Run("first start adopts credential and never enrolls", func(t *testing.T) {
		f := newContainerFixture(t)
		f.setupManaged()
		env := f.start()
		if f.registerCalls != 0 {
			t.Fatalf("managed start must never enroll")
		}
		cfg := f.readJSONMap(f.configPath())
		if cfg["runnerId"] != containerTestRunnerID || cfg["runnerToken"] != "generation-1-credential" ||
			cfg["serverUrl"] != "https://control.example.test" || cfg["workDir"] != f.b.root ||
			cfg["autoInstallEngines"] != false {
			t.Fatalf("unexpected config: %v", cfg)
		}
		if info, _ := os.Stat(f.configPath()); info.Mode().Perm() != 0o600 {
			t.Fatalf("config mode = %#o, want 0600", info.Mode().Perm())
		}
		if env[envManagedRunnerGeneration] != "1" || env[envManagedRunnerPodUID] != containerTestPodUID {
			t.Fatalf("managed instance env not forwarded: %v", env)
		}
		if _, leaked := env["ORBIT_RUNNER_CREDENTIAL_FILE"]; leaked {
			t.Fatalf("credential file env leaked")
		}
		marker := f.readJSONMap(filepath.Join(f.orbitDir(), "managed-instance.json"))
		if gen, ok := jsonExactInt(marker["generation"]); !ok || gen != 1 ||
			marker["runnerId"] != containerTestRunnerID || marker["podUid"] != containerTestPodUID {
			t.Fatalf("unexpected managed-instance.json: %v", marker)
		}
	})
	t.Run("next generation replaces only credential", func(t *testing.T) {
		f := newContainerFixture(t)
		f.setupManaged()
		f.start()
		state := filepath.Join(f.b.root, ".orbit/worktrees/session/work.txt")
		_ = os.MkdirAll(filepath.Dir(state), 0o700)
		_ = os.WriteFile(state, []byte("retained"), 0o600)
		before := f.readJSONMap(f.configPath())

		f.issueManaged(2, "generation-2-credential")
		f.env[envManagedRunnerGeneration] = "2"
		f.env[envManagedRunnerPodUID] = "9e8d7c6b-5a49-4382-9716-152433221100"
		env := f.start()
		after := f.readJSONMap(f.configPath())
		if after["runnerToken"] != "generation-2-credential" {
			t.Fatalf("token not rotated: %v", after["runnerToken"])
		}
		delete(before, "runnerToken")
		delete(after, "runnerToken")
		b1, _ := json.Marshal(before)
		b2, _ := json.Marshal(after)
		if !bytes.Equal(b1, b2) {
			t.Fatalf("config fields changed: %s vs %s", b1, b2)
		}
		if env[envManagedRunnerGeneration] != "2" {
			t.Fatalf("generation env = %q, want 2", env[envManagedRunnerGeneration])
		}
	})
	t.Run("credential for another generation refused", func(t *testing.T) {
		f := newContainerFixture(t)
		f.setupManaged()
		f.issueManaged(2, "generation-2-credential")
		f.assertRefused()
		if pathExistsOrSymlink(f.configPath()) {
			t.Fatalf("config should not be written")
		}
	})
	t.Run("stale pod or duplicate pod in same generation refused", func(t *testing.T) {
		f := newContainerFixture(t)
		f.setupManaged()
		f.start()
		f.issueManaged(3, "generation-3-credential")
		f.env[envManagedRunnerGeneration] = "3"
		f.env[envManagedRunnerPodUID] = "9e8d7c6b-5a49-4382-9716-152433221100"
		f.start()
		newest, _ := os.ReadFile(f.configPath())

		f.issueManaged(2, "generation-2-credential")
		f.env[envManagedRunnerGeneration] = "2"
		f.env[envManagedRunnerPodUID] = "11111111-2222-4333-8444-555555555555"
		f.assertRefused()
		if cur, _ := os.ReadFile(f.configPath()); !bytes.Equal(cur, newest) {
			t.Fatalf("stale pod overwrote newer config")
		}

		f.issueManaged(3, "generation-3-credential")
		f.env[envManagedRunnerGeneration] = "3"
		f.env[envManagedRunnerPodUID] = "11111111-2222-4333-8444-555555555555"
		f.assertRefused()
	})
	t.Run("another runner volume refused", func(t *testing.T) {
		f := newContainerFixture(t)
		f.setupManaged()
		f.writeConfig(map[string]any{"runnerId": "1d2c3b4a-0000-4000-8000-000000000000"})
		f.assertRefused()
		_ = os.Remove(f.configPath())
		_ = f.b.durableJSON(filepath.Join(f.orbitDir(), "managed-instance.json"), managedInstanceMarker{
			RunnerID:   "1d2c3b4a-0000-4000-8000-000000000000",
			Generation: 1,
			PodUID:     containerTestPodUID,
		})
		f.assertRefused()
	})
	t.Run("missing or ambiguous identity refused", func(t *testing.T) {
		for _, tc := range [][2]string{
			{envManagedRunnerGeneration, ""},
			{envManagedRunnerGeneration, "0"},
			{envManagedRunnerPodUID, ""},
			{envManagedRunnerPodUID, "mr-pod"},
			{"ORBIT_RUNNER_EXPECTED_ID", ""},
			{"ORBIT_RUNNER_EXPECTED_ID", "not-a-uuid"},
			{"ORBIT_RUNNER_ENROLLMENT_TOKEN_FILE", "/tmp/tok"},
		} {
			f := newContainerFixture(t)
			f.setupManaged()
			f.env[tc[0]] = tc[1]
			f.assertRefused()
		}
		f := newContainerFixture(t)
		f.setupManaged()
		f.issueManaged(1, "")
		f.assertRefused()
	})
	t.Run("uncertain enrollment refused on managed start", func(t *testing.T) {
		f := newContainerFixture(t)
		f.setupManaged()
		_ = f.b.prepare(false)
		_ = f.b.durableJSON(filepath.Join(f.orbitDir(), "registration-pending.json"), map[string]string{"name": "old"})
		f.assertRefused()
	})
}

func TestContainerDockerInstanceFileAndServerURL(t *testing.T) {
	newDockerFixture := func(t *testing.T) *containerFixture {
		f := newContainerFixture(t)
		f.setupManaged()
		delete(f.env, envManagedRunnerGeneration)
		delete(f.env, envManagedRunnerPodUID)
		f.writeInstanceFile(1, containerTestPodUID, containerTestRunnerID, nil)
		f.env[envManagedRunnerInstanceFile] = filepath.Join(f.bootstrapDir, "instance.json")
		f.env["ORBIT_RUNNER_SERVER_URL"] = "http://172.18.0.1:3000"
		return f
	}

	t.Run("instance file states generation and instanceUid", func(t *testing.T) {
		f := newDockerFixture(t)
		env := f.start()
		if env[envManagedRunnerGeneration] != "1" || env[envManagedRunnerPodUID] != containerTestPodUID {
			t.Fatalf("unexpected env: %v", env)
		}
		if _, leaked := env[envManagedRunnerInstanceFile]; leaked {
			t.Fatalf("instance file env leaked")
		}
		cfg := f.readJSONMap(f.configPath())
		if cfg["runnerToken"] != "generation-1-credential" || cfg["serverUrl"] != "http://172.18.0.1:3000" {
			t.Fatalf("unexpected config: %v", cfg)
		}
	})
	t.Run("malformed or conflicting instance file refused", func(t *testing.T) {
		cases := []func(f *containerFixture){
			func(f *containerFixture) {
				f.writeInstanceFile(1, containerTestPodUID, "1d2c3b4a-0000-4000-8000-000000000000", nil)
			},
			func(f *containerFixture) { f.writeInstanceFile(0, containerTestPodUID, containerTestRunnerID, nil) },
			func(f *containerFixture) { f.writeInstanceFile("1", containerTestPodUID, containerTestRunnerID, nil) },
			func(f *containerFixture) { f.writeInstanceFile(true, containerTestPodUID, containerTestRunnerID, nil) },
			func(f *containerFixture) { f.writeInstanceFile(1, "mr-container", containerTestRunnerID, nil) },
			func(f *containerFixture) {
				f.writeInstanceFile(1, containerTestPodUID, containerTestRunnerID, map[string]any{"extra": "x"})
			},
			func(f *containerFixture) {
				p := filepath.Join(f.bootstrapDir, "instance.json")
				_ = os.Chmod(p, 0o600)
				_ = os.WriteFile(p, []byte("not json"), 0o444)
			},
			func(f *containerFixture) { f.writeInstanceFile(2, containerTestPodUID, containerTestRunnerID, nil) },
			func(f *containerFixture) { f.env[envManagedRunnerGeneration] = "1" },
			func(f *containerFixture) { f.env[envManagedRunnerPodUID] = containerTestPodUID },
		}
		for i, mutate := range cases {
			f := newDockerFixture(t)
			mutate(f)
			if err := f.assertRefused(); err == nil {
				t.Fatalf("case %d should have been refused", i)
			}
		}
	})
	t.Run("plain HTTP allowed only for private host with credential+instance file", func(t *testing.T) {
		f := newDockerFixture(t)
		for _, okURL := range []string{
			"http://172.18.0.1:3000",
			"http://10.0.0.5",
			"http://192.168.1.12:2086",
			"http://apiserver:3000",
			"http://[fd00::1]:3000",
			"https://orbit.example.test",
		} {
			f.env["ORBIT_RUNNER_SERVER_URL"] = okURL
			got, err := f.b.serverURL()
			if err != nil || got != okURL {
				t.Fatalf("serverURL(%q) = (%q, %v), want (%q, nil)", okURL, got, err, okURL)
			}
		}
		for _, badURL := range []string{
			"http://orbit.example.test",
			"http://8.8.8.8",
			"http://user:pw@172.18.0.1",
			"ftp://172.18.0.1",
			"http://172.18.0.1/?x=1",
		} {
			f.env["ORBIT_RUNNER_SERVER_URL"] = badURL
			if _, err := f.b.serverURL(); err == nil {
				t.Fatalf("serverURL(%q) should fail", badURL)
			}
		}
		// Without instance file (k8s Pod): private IP over HTTP refused.
		delete(f.env, envManagedRunnerInstanceFile)
		f.env["ORBIT_RUNNER_SERVER_URL"] = "http://172.18.0.1:3000"
		if _, err := f.b.serverURL(); err == nil {
			t.Fatalf("HTTP to private IP without instance file should fail")
		}
		// Without credential file (enrollment): even with instance file env, private IP over HTTP refused.
		f.env[envManagedRunnerInstanceFile] = filepath.Join(f.bootstrapDir, "instance.json")
		delete(f.env, "ORBIT_RUNNER_CREDENTIAL_FILE")
		f.env["ORBIT_RUNNER_ENROLLMENT_TOKEN_FILE"] = f.tokenPath
		for _, url := range []string{"http://172.18.0.1:3000", "http://apiserver:3000", "http://[fd00::1]:3000"} {
			f.env["ORBIT_RUNNER_SERVER_URL"] = url
			if _, err := f.b.serverURL(); err == nil {
				t.Fatalf("enrollment over plain HTTP %q should fail", url)
			}
			f.assertRefused()
		}
	})
}

func writeFilesMap(t *testing.T, base string, files map[string]string) {
	t.Helper()
	for rel, content := range files {
		p := filepath.Join(base, rel)
		if err := os.MkdirAll(filepath.Dir(p), 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte(content), 0o600); err != nil {
			t.Fatal(err)
		}
		if err := os.Chmod(p, 0o600); err != nil {
			t.Fatal(err)
		}
	}
}

func setupEarlierVolume(t *testing.T, f *containerFixture) map[string]string {
	t.Helper()
	earlier := containerEarlierHome
	home := filepath.Join(f.b.root, "home")
	files := map[string]string{
		".orbit/config.json":              `{"autoInstallEngines":false,"labels":[],"maxConcurrent":1,"name":"orbit-managed","runnerId":"` + containerTestRunnerID + `","runnerToken":"generation-1-credential","serverUrl":"https://control.example.test","workDir":"` + earlier + `/orbit-repos/default"}`,
		".orbit/container-identity.json":  `{"layoutVersion":1,"runnerId":"` + containerTestRunnerID + `","serverUrl":"https://control.example.test","workDir":"` + earlier + `/orbit-repos/default"}`,
		".orbit/managed-instance.json":    `{"generation":1,"podUid":"` + containerTestPodUID + `","runnerId":"` + containerTestRunnerID + `"}`,
		".orbit/container.lock":           "",
		".orbit/runs/session-1/meta.json": `{"codexStateHome":"` + earlier + `/.codex"}`,
		".orbit/worktrees/session-1/.git": "gitdir: " + earlier + "/orbit-repos/project/.git/worktrees/session-1\n",
		".codex/auth.json":                "codex sign-in",
		".claude/.credentials.json":       "claude sign-in",
		".claude/projects/-var-lib-orbit-home--orbit-worktrees-session-1/" + containerTestConversationID + ".jsonl": "conversation\n",
		".claude/projects/-root-elsewhere/other.jsonl":                                                              "another folder's\n",
		"orbit-repos/project/README.md":                                                                             "somebody's work",
	}
	writeFilesMap(t, home, files)
	_ = os.MkdirAll(filepath.Join(home, "orbit-repos/default"), 0o700)
	f.issueManaged(2, "generation-2-credential")
	f.env[envManagedRunnerGeneration] = "2"
	f.env[envManagedRunnerPodUID] = "9e8d7c6b-5a49-4382-9716-152433221100"
	return files
}

func setupUnusedRootHome(t *testing.T, f *containerFixture) map[string]string {
	t.Helper()
	root := f.b.root
	files := map[string]string{
		".orbit/config.json":              `{"autoInstallEngines":false,"labels":[],"maxConcurrent":1,"name":"Orbit Cloud","runnerId":"` + containerTestRunnerID + `","runnerToken":"empty-home-credential","serverUrl":"https://control.example.test","workDir":"` + filepath.Join(root, "orbit-repos") + `"}`,
		".orbit/container-identity.json":  `{"layoutVersion":1,"runnerId":"` + containerTestRunnerID + `","serverUrl":"https://control.example.test","workDir":"` + filepath.Join(root, "orbit-repos") + `"}`,
		".orbit/managed-instance.json":    `{"generation":1,"podUid":"` + containerTestMiddlePodUID + `","runnerId":"` + containerTestRunnerID + `"}`,
		".orbit/container.lock":           "",
		".orbit/runs/session-1/meta.json": `{"sessionUuid":"` + containerTestConversationID + `"}`,
		".orbit/logs/runner.log":          "started on an empty home\n",
		".claude.json":                    "{}",
		".claude/projects/-home-orbit-update-now-it/" + containerTestConversationID + ".jsonl": "rebuilt in the empty home\n",
		".codex/config.toml": "",
	}
	writeFilesMap(t, root, files)
	for _, dir := range []string{"orbit-repos", "update-now-it", ".orbit/worktrees/session-1", ".kimi-code/credentials"} {
		_ = os.MkdirAll(filepath.Join(root, dir), 0o700)
	}
	return files
}

func listEmptyHomes(t *testing.T, root string) []string {
	t.Helper()
	entries, err := os.ReadDir(root)
	if err != nil {
		t.Fatal(err)
	}
	var out []string
	for _, e := range entries {
		if strings.HasPrefix(e.Name(), containerEmptyHome) {
			out = append(out, filepath.Join(root, e.Name()))
		}
	}
	return out
}

func assertEarlierMoved(t *testing.T, f *containerFixture, files map[string]string) {
	t.Helper()
	root := f.b.root
	if pathExistsOrSymlink(filepath.Join(root, "home")) || pathExistsOrSymlink(filepath.Join(root, containerMovingHome)) {
		t.Fatalf("home or moving home still present")
	}
	cfg := f.readJSONMap(f.configPath())
	if cfg["runnerId"] != containerTestRunnerID || cfg["runnerToken"] != "generation-2-credential" ||
		cfg["name"] != "orbit-managed" || cfg["workDir"] != root {
		t.Fatalf("unexpected moved config: %v", cfg)
	}
	if f.readJSONMap(filepath.Join(f.orbitDir(), "container-identity.json"))["workDir"] != root {
		t.Fatalf("identity workDir not updated")
	}
	for _, rel := range []string{
		".codex/auth.json",
		".claude/.credentials.json",
		"orbit-repos/project/README.md",
		".orbit/runs/session-1/meta.json",
		".orbit/worktrees/session-1/.git",
		".claude/projects/-root-elsewhere/other.jsonl",
	} {
		got, err := os.ReadFile(filepath.Join(root, rel))
		if err != nil || string(got) != files[rel] {
			t.Fatalf("file %s = %q (%v), want %q", rel, string(got), err, files[rel])
		}
	}
	todaySlug := containerClaudeSlug(filepath.Join(root, ".orbit/worktrees/session-1"))
	conv, err := os.ReadFile(filepath.Join(root, ".claude/projects", todaySlug, containerTestConversationID+".jsonl"))
	if err != nil || string(conv) != "conversation\n" {
		t.Fatalf("claude conversation not rewritten: %v", err)
	}
	if pathExistsOrSymlink(filepath.Join(root, ".claude/projects/-var-lib-orbit-home--orbit-worktrees-session-1")) {
		t.Fatalf("old claude project slug still exists")
	}
	if pathExistsOrSymlink(filepath.Join(root, "orbit-repos/default")) {
		t.Fatalf("empty orbit-repos/default should be removed")
	}
}

func assertUnusedSetAside(t *testing.T, f *containerFixture, unused map[string]string) {
	t.Helper()
	asides := listEmptyHomes(t, f.b.root)
	if len(asides) != 1 {
		t.Fatalf("empty homes = %v, want 1", asides)
	}
	if !regexp.MustCompile(`^\.orbit-empty-home-[0-9]{8}T[0-9]{6}Z$`).MatchString(filepath.Base(asides[0])) {
		t.Fatalf("unexpected empty home name: %s", asides[0])
	}
	if pathExistsOrSymlink(filepath.Join(f.b.root, containerSettingAside)) {
		t.Fatalf("setting-aside dir still present")
	}
	for rel, want := range unused {
		got, err := os.ReadFile(filepath.Join(asides[0], rel))
		if err != nil || string(got) != want {
			t.Fatalf("set-aside file %s mismatch: %v", rel, err)
		}
	}
	for _, dir := range []string{"orbit-repos", "update-now-it", ".orbit/worktrees/session-1", ".kimi-code/credentials"} {
		if !isRealDir(filepath.Join(asides[0], dir)) {
			t.Fatalf("set-aside dir missing: %s", dir)
		}
	}
	if pathExistsOrSymlink(filepath.Join(f.b.root, "update-now-it")) {
		t.Fatalf("unused workspace folder left at root")
	}
}

func TestContainerEarlierHomeMigration(t *testing.T) {
	t.Run("moves earlier home and is idempotent", func(t *testing.T) {
		f := newContainerFixture(t)
		f.setupManaged()
		files := setupEarlierVolume(t, f)
		f.start()
		assertEarlierMoved(t, f, files)
		f.start()
		assertEarlierMoved(t, f, files)
	})
	t.Run("fresh bootstrap folders beside earlier home give way", func(t *testing.T) {
		f := newContainerFixture(t)
		f.setupManaged()
		files := setupEarlierVolume(t, f)
		_ = f.b.prepare(false)
		_ = os.WriteFile(filepath.Join(f.orbitDir(), "config.json"), []byte(`{"runnerId":"`+containerTestRunnerID+`","name":"Orbit Cloud"}`), 0o600)
		_ = os.WriteFile(filepath.Join(f.orbitDir(), "managed-instance.json"), []byte(`{"runnerId":"`+containerTestRunnerID+`","generation":1}`), 0o600)
		_ = os.WriteFile(filepath.Join(f.orbitDir(), "container.lock"), nil, 0o600)
		f.start()
		assertEarlierMoved(t, f, files)
	})
	t.Run("unused root home is set aside and never deleted", func(t *testing.T) {
		f := newContainerFixture(t)
		f.setupManaged()
		files := setupEarlierVolume(t, f)
		unused := setupUnusedRootHome(t, f)
		f.start()
		if !strings.Contains(f.stderr.String(), "set aside in") || strings.Contains(f.stderr.String(), "leaves the first as it is") {
			t.Fatalf("unexpected stderr: %s", f.stderr.String())
		}
		assertEarlierMoved(t, f, files)
		assertUnusedSetAside(t, f, unused)
		// Next start emits no warning and changes nothing.
		f.stderr.Reset()
		f.start()
		if f.stderr.Len() != 0 {
			t.Fatalf("second start emitted stderr: %s", f.stderr.String())
		}
		assertEarlierMoved(t, f, files)
		assertUnusedSetAside(t, f, unused)
	})
	t.Run("used root home is kept and earlier left with warning", func(t *testing.T) {
		uses := []struct {
			kind string
			rel  string
		}{
			{"a sign-in at", ".claude/.credentials.json"},
			{"a sign-in at", ".orbit/claude-accounts/a1/.credentials.json"},
			{"a sign-in at", ".codex/auth.json"},
			{"a sign-in at", ".orbit/codex-accounts/a1/auth.json"},
			{"a sign-in at", ".kimi-code/credentials/kimi-code.json"},
			{"a sign-in at", ".orbit/kimi-accounts/a1/credentials/kimi-code.json"},
			{"a sign-in at", ".orbit/antigravity/google/antigravity-cli/antigravity-oauth-token"},
			{"a sign-in at", ".orbit/antigravity-accounts/a1/antigravity-cli/antigravity-oauth-token"},
			{"a sign-in at", ".orbit/antigravity-accounts/a1/antigravity-cli/antigravity-oauth-token-unified"},
			{"a sign-in at", ".orbit/cursor/default/xdg-config/cursor/auth.json"},
			{"a sign-in at", ".orbit/cursor-accounts/a1/xdg-config/cursor/auth.json"},
			{"a workspace file at", "update-now-it/README.md"},
			{"a workspace file at", "orbit-repos/project/README.md"},
			{"a workspace file at", "projects/deep/workspace/notes.txt"},
			{"a workspace file at", ".orbit/worktrees/session-1/main.go"},
		}
		for _, tc := range uses {
			t.Run(tc.rel, func(t *testing.T) {
				f := newContainerFixture(t)
				f.setupManaged()
				setupEarlierVolume(t, f)
				setupUnusedRootHome(t, f)
				usePath := filepath.Join(f.b.root, tc.rel)
				_ = os.MkdirAll(filepath.Dir(usePath), 0o700)
				_ = os.WriteFile(usePath, []byte("real use"), 0o600)
				f.start()
				if !strings.Contains(f.stderr.String(), "leaves the first as it is") ||
					!strings.Contains(f.stderr.String(), "("+tc.kind+" "+usePath+")") {
					t.Fatalf("unexpected stderr: %s", f.stderr.String())
				}
				if f.readJSONMap(f.configPath())["name"] != "Orbit Cloud" {
					t.Fatalf("expected root home to stay active")
				}
				if !isRealRegularFile(filepath.Join(f.b.root, "home/.orbit/config.json")) {
					t.Fatalf("earlier home should remain untouched")
				}
				if len(listEmptyHomes(t, f.b.root)) != 0 {
					t.Fatalf("should not set aside used root home")
				}
			})
		}
	})
	t.Run("symlink in workspace counts as use", func(t *testing.T) {
		f := newContainerFixture(t)
		f.setupManaged()
		setupEarlierVolume(t, f)
		setupUnusedRootHome(t, f)
		_ = os.Symlink("/elsewhere", filepath.Join(f.b.root, "update-now-it/src"))
		f.start()
		if !strings.Contains(f.stderr.String(), "a workspace file at") {
			t.Fatalf("expected workspace file warning, got %s", f.stderr.String())
		}
	})
	t.Run("lock on root home stops set-aside", func(t *testing.T) {
		f := newContainerFixture(t)
		f.setupManaged()
		setupEarlierVolume(t, f)
		setupUnusedRootHome(t, f)
		fd, err := unix.Open(filepath.Join(f.orbitDir(), "container.lock"), unix.O_RDWR, 0)
		if err != nil {
			t.Fatal(err)
		}
		defer unix.Close(fd)
		if err := unix.Flock(fd, unix.LOCK_EX|unix.LOCK_NB); err != nil {
			t.Fatal(err)
		}
		f.assertRefused()
		if pathExistsOrSymlink(filepath.Join(f.b.root, containerSettingAside)) {
			t.Fatalf("setting-aside dir should not be created when root lock held")
		}
	})
	t.Run("lock on earlier home stops move", func(t *testing.T) {
		f := newContainerFixture(t)
		f.setupManaged()
		setupEarlierVolume(t, f)
		fd, err := unix.Open(filepath.Join(f.b.root, "home/.orbit/container.lock"), unix.O_RDWR, 0)
		if err != nil {
			t.Fatal(err)
		}
		defer unix.Close(fd)
		if err := unix.Flock(fd, unix.LOCK_EX|unix.LOCK_NB); err != nil {
			t.Fatal(err)
		}
		f.assertRefused()
		if pathExistsOrSymlink(f.orbitDir()) {
			t.Fatalf("root .orbit should not be created when earlier home lock held")
		}
	})
	t.Run("folder named home on modern volume is not treated as earlier home", func(t *testing.T) {
		f := newContainerFixture(t)
		f.setupManaged()
		_ = f.b.prepare(false)
		ws := filepath.Join(f.b.root, "home/.orbit")
		_ = os.MkdirAll(ws, 0o700)
		_ = os.WriteFile(filepath.Join(ws, "checkout-exclude"), []byte("a repository's own .orbit"), 0o600)
		f.start()
		got, _ := os.ReadFile(filepath.Join(ws, "checkout-exclude"))
		if string(got) != "a repository's own .orbit" {
			t.Fatalf("workspace home/.orbit was disturbed")
		}
	})
	t.Run("crash recovery at every rename (plain and with unused root home)", func(t *testing.T) {
		for _, withUnused := range []bool{false, true} {
			name := "plain"
			if withUnused {
				name = "with_unused_root"
			}
			t.Run(name, func(t *testing.T) {
				// First count total renames in a full run.
				countFix := newContainerFixture(t)
				countFix.setupManaged()
				setupEarlierVolume(t, countFix)
				if withUnused {
					setupUnusedRootHome(t, countFix)
				}
				totalRenames := 0
				countFix.b.rename = func(a, b string) error {
					totalRenames++
					return os.Rename(a, b)
				}
				countFix.start()
				if totalRenames < 5 {
					t.Fatalf("expected multiple renames, got %d", totalRenames)
				}

				for stopAt := 1; stopAt <= totalRenames; stopAt++ {
					f := newContainerFixture(t)
					f.setupManaged()
					files := setupEarlierVolume(t, f)
					var unused map[string]string
					if withUnused {
						unused = setupUnusedRootHome(t, f)
					}
					done := 0
					f.b.rename = func(a, b string) error {
						done++
						if done == stopAt {
							return errors.New("container stopped here")
						}
						return os.Rename(a, b)
					}
					if err := f.b.dispatch([]string{"run"}); err == nil {
						t.Fatalf("stopAt=%d: expected simulated crash error", stopAt)
					}
					if f.handoffCalls != 0 {
						t.Fatalf("stopAt=%d: handoff should not have been called", stopAt)
					}
					// Resume with normal rename and verify full recovery.
					f.b.rename = os.Rename
					f.stderr.Reset()
					f.start()
					if strings.Contains(f.stderr.String(), "leaves the first as it is") {
						t.Fatalf("stopAt=%d: unexpected refusal warning on resume: %s", stopAt, f.stderr.String())
					}
					assertEarlierMoved(t, f, files)
					if withUnused {
						assertUnusedSetAside(t, f, unused)
					} else if len(listEmptyHomes(t, f.b.root)) != 0 {
						t.Fatalf("stopAt=%d: unexpected empty home created", stopAt)
					}
				}
			})
		}
	})
}
