package main

import (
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
