package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"testing"
)

// codexWindows makes this runner one that runs Codex on Windows, whose unelevated sandbox starts a
// command or does not, for one test. It returns how many times the sandbox was asked.
func codexWindows(t *testing.T, sandboxStarts bool) *int {
	t.Helper()
	asked := 0
	prevOS, prevStarts := codexOnWindows, codexUnelevatedSandboxStarts
	codexOnWindows = func() bool { return true }
	codexUnelevatedSandboxStarts = func() bool { asked++; return sandboxStarts }
	t.Cleanup(func() { codexOnWindows, codexUnelevatedSandboxStarts = prevOS, prevStarts })
	return &asked
}

// On Windows a session starts Codex with its unelevated sandbox, and its init event says so.
func TestCodexOnWindowsStartsWithTheUnelevatedSandbox(t *testing.T) {
	codexWindows(t, true)
	sandbox := codexWindowsSandboxFor(t.TempDir())
	if got, want := sandbox.appendConfig([]string{"app-server"}), []string{"app-server", "-c", `windows.sandbox="unelevated"`}; !reflect.DeepEqual(got, want) {
		t.Errorf("app-server args = %q, want %q", got, want)
	}
	if got := sandbox.record(map[string]interface{}{"subtype": "init"})["windowsSandbox"]; got != "unelevated" {
		t.Errorf("init records windowsSandbox = %v, want unelevated", got)
	}
}

// A Codex home whose config.toml names a mode keeps it: Orbit passes none, records that one, and does not
// ask whether the unelevated sandbox starts.
func TestCodexOnWindowsKeepsTheSandboxItsConfigNames(t *testing.T) {
	asked := codexWindows(t, true)
	home := t.TempDir()
	config := "model = \"gpt-5\"\n\n[windows]\nsandbox = \"elevated\"\n"
	if err := os.WriteFile(filepath.Join(home, "config.toml"), []byte(config), 0o600); err != nil {
		t.Fatal(err)
	}
	sandbox := codexWindowsSandboxFor(home)
	if got := sandbox.appendConfig([]string{"app-server"}); !reflect.DeepEqual(got, []string{"app-server"}) {
		t.Errorf("app-server args = %q, want no windows.sandbox override", got)
	}
	if got := sandbox.record(map[string]interface{}{})["windowsSandbox"]; got != "elevated" {
		t.Errorf("init records windowsSandbox = %v, want elevated", got)
	}
	if *asked != 0 {
		t.Errorf("the unelevated sandbox was asked %d time(s) for a home that chose its own", *asked)
	}
}

// Where the unelevated sandbox cannot start a command (a runner with no desktop session), Codex starts as it
// did before, and the session records that its sandbox is off.
func TestCodexOnWindowsRunsWithoutASandboxThatCannotStart(t *testing.T) {
	codexWindows(t, false)
	sandbox := codexWindowsSandboxFor(t.TempDir())
	if got := sandbox.appendConfig([]string{"app-server"}); !reflect.DeepEqual(got, []string{"app-server"}) {
		t.Errorf("app-server args = %q, want no windows.sandbox override", got)
	}
	if got := sandbox.record(map[string]interface{}{})["windowsSandbox"]; got != "off" {
		t.Errorf("init records windowsSandbox = %v, want off", got)
	}
}

// Off Windows nothing is passed, recorded or asked.
func TestCodexOffWindowsHasNoWindowsSandbox(t *testing.T) {
	asked := codexWindows(t, true)
	codexOnWindows = func() bool { return false }
	sandbox := codexWindowsSandboxFor(t.TempDir())
	if got := sandbox.appendConfig([]string{"app-server"}); !reflect.DeepEqual(got, []string{"app-server"}) {
		t.Errorf("app-server args = %q, want them unchanged", got)
	}
	if payload := sandbox.record(map[string]interface{}{}); len(payload) != 0 {
		t.Errorf("init records %v, want nothing", payload)
	}
	if *asked != 0 {
		t.Errorf("the unelevated sandbox was asked %d time(s) off Windows", *asked)
	}
}

func writeSandboxSIDs(t *testing.T, home string, sids map[string]interface{}) {
	t.Helper()
	raw, err := json.Marshal(sids)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(home, codexSandboxSIDsFile), raw, 0o600); err != nil {
		t.Fatal(err)
	}
}

func readSandboxSIDs(t *testing.T, path string) map[string]interface{} {
	t.Helper()
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	var sids map[string]interface{}
	if err := json.Unmarshal(raw, &sids); err != nil {
		t.Fatalf("%s is not what Codex wrote: %v", path, err)
	}
	return sids
}

// A session-local Codex home starts with the sandbox SIDs the homes before it made, so the directories every
// session shares are granted to one SID each rather than to one more per session. What it made for its own
// checkout goes once the checkout does.
func TestCodexSessionHomesShareTheirWindowsSandboxSIDs(t *testing.T) {
	codexWindows(t, true)
	t.Setenv("ORBIT_HOME", t.TempDir())
	caches, checkout, repoGit := filepath.ToSlash(t.TempDir()), filepath.ToSlash(t.TempDir()), filepath.ToSlash(t.TempDir())

	// The first home has nothing to start from, and Codex makes its SIDs.
	first := t.TempDir()
	seedCodexSandboxSIDs(first)
	if _, err := os.Stat(filepath.Join(first, codexSandboxSIDsFile)); err == nil {
		t.Fatal("the first home was given SIDs nobody had made")
	}
	writeSandboxSIDs(t, first, map[string]interface{}{
		"workspace": "S-first", "readonly": "S-first-ro",
		"workspace_by_cwd":      map[string]string{checkout: "S-checkout"},
		"writable_root_by_path": map[string]string{caches: "S-caches"},
	})
	keepCodexSandboxSIDs(first)

	// The second starts with them, and makes one more for a directory the first never ran in.
	second := t.TempDir()
	seedCodexSandboxSIDs(second)
	seeded := readSandboxSIDs(t, filepath.Join(second, codexSandboxSIDsFile))
	if got := seeded["writable_root_by_path"].(map[string]interface{})[caches]; got != "S-caches" {
		t.Fatalf("the second home starts with %v for the cache root, want the first home's S-caches", got)
	}
	if err := os.RemoveAll(filepath.FromSlash(checkout)); err != nil {
		t.Fatal(err)
	}
	writeSandboxSIDs(t, second, map[string]interface{}{
		"workspace": "S-second", "readonly": "S-second-ro",
		"workspace_by_cwd":      map[string]string{checkout: "S-checkout"},
		"writable_root_by_path": map[string]string{caches: "S-other", repoGit: "S-git"},
	})
	keepCodexSandboxSIDs(second)

	kept := readSandboxSIDs(t, keptCodexSandboxSIDs())
	want := map[string]interface{}{
		"workspace": "S-first", "readonly": "S-first-ro",
		"workspace_by_cwd":      map[string]interface{}{},
		"writable_root_by_path": map[string]interface{}{caches: "S-caches", repoGit: "S-git"},
	}
	if !reflect.DeepEqual(kept, want) {
		t.Errorf("the runner keeps %v, want %v", kept, want)
	}

	// A home that has its own SIDs keeps them.
	seedCodexSandboxSIDs(second)
	if got := readSandboxSIDs(t, filepath.Join(second, codexSandboxSIDsFile))["workspace"]; got != "S-second" {
		t.Errorf("a home's own SIDs were replaced: workspace = %v", got)
	}
}

// Off Windows a Codex home is given nothing and nothing is kept.
func TestCodexSandboxSIDsAreLeftAloneOffWindows(t *testing.T) {
	codexWindows(t, true)
	codexOnWindows = func() bool { return false }
	t.Setenv("ORBIT_HOME", t.TempDir())
	home := t.TempDir()
	writeSandboxSIDs(t, home, map[string]interface{}{"workspace": "S-1"})
	keepCodexSandboxSIDs(home)
	if _, err := os.Stat(keptCodexSandboxSIDs()); err == nil {
		t.Error("SIDs were kept off Windows")
	}
}

// A turn whose commands run in the Windows sandbox is told that Git writes need escalated permissions; a turn
// with no sandbox to run in, in another mode or on another OS is told nothing.
func TestCodexTurnInTheWindowsSandboxIsToldHowToRunGitWrites(t *testing.T) {
	note := func(sandbox codexWindowsSandbox, mode string) interface{} {
		job := &ClaimedSession{SessionID: "session-git-note", Agent: AgentExecConfig{PermissionMode: mode}}
		turn := codexTurnParams("thread-1", job, "/repo", "/up", "turn-1", "work", nil,
			codexTurnContextOptions{Mode: codexInstructionsAdditionalContext, Generation: 3, WindowsSandbox: sandbox})
		additional, _ := turn["additionalContext"].(map[string]interface{})
		entry, _ := additional["orbit_00000003_windows_sandbox_git"].(map[string]interface{})
		return entry["value"]
	}
	if got := note(codexWindowsSandbox{Mode: "unelevated"}, "auto"); got != codexWindowsSandboxGitNote {
		t.Errorf("an Auto turn in the unelevated sandbox is told %v, want the Git note", got)
	}
	if got := note(codexWindowsSandbox{Mode: "elevated", FromConfig: true}, "auto"); got != codexWindowsSandboxGitNote {
		t.Errorf("an Auto turn in the elevated sandbox is told %v, want the Git note", got)
	}
	for name, got := range map[string]interface{}{
		"sandbox off":   note(codexWindowsSandbox{Mode: "off"}, "auto"),
		"another OS":    note(codexWindowsSandbox{}, "auto"),
		"no sandbox in": note(codexWindowsSandbox{Mode: "unelevated"}, "dontAsk"),
	} {
		if got != nil {
			t.Errorf("%s: the turn is told %v, want nothing about Git", name, got)
		}
	}
}
