//go:build linux || darwin

package main

import (
	"context"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"testing"
)

func TestAutoSandboxRootsAndProtectedDirectories(t *testing.T) {
	t.Setenv("ORBIT_HOME", t.TempDir())
	if err := os.MkdirAll(runnerCacheRoot(), 0700); err != nil {
		t.Fatal(err)
	}
	work, engine, gateDir, dir, agentDir, extraHidden := t.TempDir(), t.TempDir(), t.TempDir(), t.TempDir(), t.TempDir(), t.TempDir()
	// Stand in for the availability probe so policy construction is covered
	// on builders that disable user namespaces.
	binary := "bwrap"
	if runtime.GOOS == "darwin" {
		binary = "sandbox-exec"
	}
	if err := os.WriteFile(filepath.Join(engine, binary), []byte("#!/bin/sh\nexit 0\n"), 0700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", engine)
	repo := t.TempDir()
	gitDir := filepath.Join(repo, ".git")
	if err := os.Mkdir(gitDir, 0700); err != nil {
		t.Fatal(err)
	}
	job := &ClaimedSession{SessionID: "session-test", WT: &Worktree{RepoDir: repo}}
	sandbox, reason := detectAutoSandbox(context.Background(), job, work)
	if sandbox == nil {
		t.Fatal(reason)
	}

	// Protected directories inside the workspace must be refused fail-closed.
	insideWork := filepath.Join(work, "nested-agent")
	if err := os.MkdirAll(insideWork, 0700); err != nil {
		t.Fatal(err)
	}
	if _, _, err := prepareAutoLauncher(sandbox, work, t.TempDir(), autoLauncherOptions{AgentDir: insideWork}); err == nil {
		t.Fatal("expected prepareAutoLauncher to reject hidden directory inside workspace")
	}

	// Fresh sandbox for valid launcher preparation.
	sandbox, reason = detectAutoSandbox(context.Background(), job, work)
	if sandbox == nil {
		t.Fatal(reason)
	}
	configPath, _, err := prepareAutoLauncher(sandbox, work, dir, autoLauncherOptions{
		EngineDir:   engine,
		ExtraSealed: []string{gateDir},
		AgentDir:    agentDir,
		ExtraHidden: []string{extraHidden},
	})
	if err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile(configPath)
	if err != nil {
		t.Fatal(err)
	}
	var config autoShellConfig
	if err := json.Unmarshal(data, &config); err != nil {
		t.Fatal(err)
	}
	for _, path := range []string{work, uploadsDir(job.SessionID), "/tmp", runnerCacheRoot(), gitDir} {
		real, err := filepath.EvalSymlinks(path)
		if err != nil || !slices.Contains(config.Roots, real) {
			t.Fatalf("missing writable root %s: %v", path, config.Roots)
		}
	}
	for _, path := range []string{filepath.Join(dir, "bin"), engine, gateDir} {
		real, err := filepath.EvalSymlinks(path)
		if err != nil || !slices.Contains(config.Sealed, real) {
			t.Fatalf("missing sealed directory %s: %v", path, config.Sealed)
		}
	}
	for _, path := range []string{filepath.Dir(config.Socket), agentDir, extraHidden} {
		real, err := filepath.EvalSymlinks(path)
		if err != nil || !slices.Contains(config.Hidden, real) {
			t.Fatalf("missing hidden directory %s: %v", path, config.Hidden)
		}
		for _, platform := range []string{"linux", "darwin"} {
			for _, outsideWrites := range []bool{false, true} {
				policy := config.sandbox()
				policy.platform = platform
				cmd := exec.Command("/bin/true")
				policy.wrapWithGrant(cmd, outsideWrites)
				args := strings.Join(cmd.Args, " ")
				if platform == "linux" {
					if !strings.Contains(args, "--tmpfs "+real+" --remount-ro "+real) {
						t.Fatalf("missing linux mask for %s (outsideWrites=%t): %s", real, outsideWrites, args)
					}
					wantRoot := "--ro-bind / /"
					if outsideWrites {
						wantRoot = "--bind / /"
					}
					if !strings.Contains(args, wantRoot) {
						t.Fatalf("missing %q (outsideWrites=%t): %s", wantRoot, outsideWrites, args)
					}
				} else {
					if !strings.Contains(args, "(deny file-read* (subpath \""+real+"\"))") ||
						!strings.Contains(args, "(deny file-write* (subpath \""+real+"\"))") {
						t.Fatalf("missing darwin mask for %s (outsideWrites=%t): %s", real, outsideWrites, args)
					}
					hasAllowWrite := strings.Contains(args, "(allow file-write*)\n")
					if hasAllowWrite != outsideWrites {
						t.Fatalf("darwin allow file-write* = %t, want %t: %s", hasAllowWrite, outsideWrites, args)
					}
				}
			}
		}
	}
}

func TestAutoDirectHelperConsumesOnlyPinnedParentGrant(t *testing.T) {
	helper, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	// Print the real helper's sandbox arguments to observe the selected policy.
	probe := filepath.Join(dir, "probe")
	if err := os.WriteFile(probe, []byte("#!/bin/sh\nprintf '%s\\n' \"$@\"\n"), 0700); err != nil {
		t.Fatal(err)
	}
	config := autoShellConfig{Binary: probe, Platform: runtime.GOOS, Socket: filepath.Join(dir, "broker.sock"), Helper: helper}
	data, err := json.Marshal(config)
	if err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(dir, "config")
	if err := os.WriteFile(path, data, 0600); err != nil {
		t.Fatal(err)
	}
	cwd, err := filepath.EvalSymlinks(dir)
	if err != nil {
		t.Fatal(err)
	}
	linkDir := filepath.Join(t.TempDir(), "cwd-link")
	if err := os.Symlink(cwd, linkDir); err != nil {
		t.Fatal(err)
	}
	command := "printf '%s' 'command with spaces'"
	key := autoGrantKey{"conversation", cwd, command}
	b, err := startAutoGrantBroker(path)
	if err != nil {
		t.Fatal(err)
	}
	defer b.close()
	b.pinProcess(os.Getpid())
	b.add("approved", key)
	go b.serve()

	run := func(runDir, conversation, cmdText string, indirect bool, wantOutside bool) {
		t.Helper()
		args := append([]string{helper}, autoBashArgs(path, conversation, cmdText)...)
		if indirect {
			args = append([]string{"/bin/sh", "-c", `"$@"; exit $?`, "sh"}, args...)
		}
		cmd := exec.Command(args[0], args[1:]...)
		cmd.Dir = runDir
		out, err := cmd.CombinedOutput()
		if err != nil {
			t.Fatalf("%v: %s", err, out)
		}
		got := strings.Contains(string(out), "--bind\n/\n/\n") || strings.Contains(string(out), "(allow file-write*)\n")
		if got != wantOutside || !strings.HasSuffix(string(out), cmdText+"\n") {
			t.Fatalf("outside writes = %v, want %v: %s", got, wantOutside, out)
		}
	}

	// Indirect child, wrong conversation, and wrong command must fail closed without consuming the grant.
	run(cwd, key.Conversation, command, true, false)
	run(cwd, "different", command, false, false)
	run(cwd, key.Conversation, "printf other", false, false)
	// Exact direct child consumes the one-shot grant.
	run(cwd, key.Conversation, command, false, true)
	// Replay of the exact direct child is sandboxed again.
	run(cwd, key.Conversation, command, false, false)

	// Symlinked cwd resolves to the canonical cwd and matches the grant.
	b.add("approved-symlink", key)
	run(linkDir, key.Conversation, command, false, true)

	// Turn-boundary revoke invalidates unused grants.
	b.add("approved-revoked", key)
	b.revoke()
	run(cwd, key.Conversation, command, false, false)
}

func TestAutoBashRealSandboxConfinementAndPrivateState(t *testing.T) {
	t.Setenv("ORBIT_HOME", t.TempDir())
	if err := os.MkdirAll(runnerCacheRoot(), 0700); err != nil {
		t.Fatal(err)
	}
	work, dir, engine, agent := t.TempDir(), t.TempDir(), t.TempDir(), t.TempDir()
	sandbox, reason := detectAutoSandbox(context.Background(), nil, work)
	if sandbox == nil {
		t.Skip(reason)
	}
	// Create an outside-root directory under real HOME to verify write denial
	// when sandboxed and write allowance after consuming an escape grant.
	realHome, err := os.UserHomeDir()
	if err != nil {
		t.Fatal(err)
	}
	outside, err := os.MkdirTemp(realHome, ".orbit-auto-sandbox-test-")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(outside)
	outsideResolved, err := filepath.EvalSymlinks(outside)
	if err != nil {
		t.Fatal(err)
	}
	outsideWriteable := false
	for _, root := range sandbox.roots {
		if within(root, outsideResolved) {
			outsideWriteable = true
			break
		}
	}

	path, helper, err := prepareAutoLauncher(sandbox, work, dir, autoLauncherOptions{
		EngineDir: engine,
		AgentDir:  agent,
	})
	if err != nil {
		t.Fatal(err)
	}
	secret := filepath.Join(agent, "auth.json")
	if err := os.WriteFile(secret, []byte("byok-secret-marker"), 0600); err != nil {
		t.Fatal(err)
	}
	b, err := startAutoGrantBroker(path)
	if err != nil {
		t.Fatal(err)
	}
	defer b.close()
	b.pinProcess(os.Getpid())
	go b.serve()
	cwd, err := filepath.EvalSymlinks(work)
	if err != nil {
		t.Fatal(err)
	}

	// Verify secret & socket stay hidden in both sandboxed and escape-granted runs,
	// and BASH_ENV startup hook is scrubbed.
	poisonMarker := filepath.Join(work, "bash-env-ran")
	bashEnvFile := filepath.Join(work, "startup.sh")
	if err := os.WriteFile(bashEnvFile, []byte("touch "+shellQuote(poisonMarker)+"\n"), 0600); err != nil {
		t.Fatal(err)
	}
	command := "set -- " + shellQuote(secret) + " " + shellQuote(b.socketPath) + `; test ! -r "$1" && test ! -S "$2" && touch result`
	for _, approved := range []bool{false, true} {
		if approved {
			b.add("approval-hide", autoGrantKey{"session", cwd, command})
		}
		cmd := exec.Command(helper, autoBashArgs(path, "session", command)...)
		cmd.Dir = cwd
		cmd.Env = append(os.Environ(), "BASH_ENV="+bashEnvFile)
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("approved=%t: %v: %s", approved, err, out)
		}
		if err := os.Remove(filepath.Join(work, "result")); err != nil {
			t.Fatal(err)
		}
		if _, err := os.Stat(poisonMarker); !os.IsNotExist(err) {
			t.Fatalf("approved=%t: BASH_ENV executed", approved)
		}
	}

	// Verify outside write is denied without a grant and permitted with a one-shot
	// grant while private state (agentDir + socket) still stays hidden.
	if !outsideWriteable {
		outsideFile := filepath.Join(outside, "escaped.txt")
		writeCmd := "set -- " + shellQuote(secret) + " " + shellQuote(b.socketPath) + " " + shellQuote(outsideFile) +
			`; test ! -r "$1" && test ! -S "$2" && printf ok > "$3"`
		cmd := exec.Command(helper, autoBashArgs(path, "session", writeCmd)...)
		cmd.Dir = cwd
		if out, err := cmd.CombinedOutput(); err == nil {
			t.Fatalf("unsanctioned outside write succeeded: %s", out)
		}
		if _, err := os.Stat(outsideFile); !os.IsNotExist(err) {
			t.Fatalf("outside file exists after sandboxed refusal: %v", err)
		}

		b.add("approval-outside", autoGrantKey{"session", cwd, writeCmd})
		cmd = exec.Command(helper, autoBashArgs(path, "session", writeCmd)...)
		cmd.Dir = cwd
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("approved outside write failed: %v: %s", err, out)
		}
		if data, err := os.ReadFile(outsideFile); err != nil || string(data) != "ok" {
			t.Fatalf("outside file = %q, %v", data, err)
		}
	}
}
