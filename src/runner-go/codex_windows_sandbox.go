package main

import (
	"context"
	"os"
	"path/filepath"
	"runtime"
	"sync"
	"time"
)

// Codex's command sandbox on Windows.
//
// On Windows Codex has no sandbox until its configuration names one (`windows.sandbox`). Left unset it runs
// with the sandbox off (measured 2026-12-03 on Codex 0.173.0: its sandbox log reads "Windows sandbox
// selection: disabled"): a workspace-write turn then has nothing to run a command in, so every command
// goes to Codex's reviewer first and, once allowed, runs with all of the user's rights.
//
// The two modes it offers are "elevated", which an administrator has to set up once on the machine, and
// "unelevated", which runs each command under a restricted token and needs nothing set up. A session starts
// Codex with "unelevated", so Auto's workspace-write boundary is enforced on Windows too. A Codex home whose
// own config.toml names a mode keeps it: whoever ran the administrator setup has said which they want.
//
// The unelevated sandbox runs a command on a desktop of its own, which Windows gives only a signed-in
// session. A runner started from the logon task has one. A runner started over SSH does not, and every
// program that loads user32 (PowerShell, which is Codex's shell, and git) then dies as it starts with
// 0xC0000142, which Codex does not get round: the turn reports each command failed. So the runner asks
// Codex's own sandbox to start PowerShell once, and where it cannot, Codex starts as it did before, with the
// sandbox off.

const (
	// codexWindowsSandboxDefault is the mode Orbit starts Codex with on Windows.
	codexWindowsSandboxDefault = "unelevated"
	// codexWindowsSandboxOff is what a session records when Codex runs with no sandbox of its own.
	codexWindowsSandboxOff = "off"
)

// codexOnWindows is whether this runner runs Codex on Windows. A seam for tests.
var codexOnWindows = func() bool { return runtime.GOOS == "windows" }

// codexWindowsSandbox is the Windows sandbox one session's Codex runs commands in: its mode, and whether
// the Codex home's own config.toml chose it rather than Orbit. The zero value is every other OS.
type codexWindowsSandbox struct {
	Mode       string
	FromConfig bool
}

// codexWindowsSandboxFor reads the mode a Codex started in codexHome runs with.
func codexWindowsSandboxFor(codexHome string) codexWindowsSandbox {
	if !codexOnWindows() {
		return codexWindowsSandbox{}
	}
	if config, err := os.ReadFile(filepath.Join(codexHome, "config.toml")); err == nil {
		if mode := kimiConfigStrings(config)["windows\x00sandbox"]; mode != "" {
			return codexWindowsSandbox{Mode: mode, FromConfig: true}
		}
	}
	if !codexUnelevatedSandboxStarts() {
		return codexWindowsSandbox{Mode: codexWindowsSandboxOff}
	}
	return codexWindowsSandbox{Mode: codexWindowsSandboxDefault}
}

// appendConfig names Orbit's default to app-server. A mode the Codex home chose is Codex's own to read, and
// off is what Codex runs with when told nothing.
func (s codexWindowsSandbox) appendConfig(args []string) []string {
	if s.Mode != codexWindowsSandboxDefault || s.FromConfig {
		return args
	}
	return append(args, "-c", `windows.sandbox="`+codexWindowsSandboxDefault+`"`)
}

// record adds the mode to a session's init event, so the transcript says which sandbox its commands ran in.
func (s codexWindowsSandbox) record(payload map[string]interface{}) map[string]interface{} {
	if s.Mode != "" {
		payload["windowsSandbox"] = s.Mode
	}
	return payload
}

// codexUnelevatedSandboxStarts is whether Codex's unelevated sandbox can start PowerShell where this runner
// runs, asked once: the answer is the runner's logon session's, which does not change while it runs. A var so
// a test can answer for it.
var codexUnelevatedSandboxStarts = sync.OnceValue(func() bool {
	dir, err := os.MkdirTemp("", "orbit-codex-sandbox-")
	if err != nil {
		logln("codex: Windows sandbox not checked, so Codex runs with its sandbox off:", err)
		return false
	}
	defer os.RemoveAll(dir)
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	cmd := engineCommandContext(ctx, "codex", "sandbox", "-c", `windows.sandbox="`+codexWindowsSandboxDefault+`"`,
		"powershell.exe", "-NoProfile", "-NonInteractive", "-Command", "exit 0")
	cmd.Dir = dir
	cmd.WaitDelay = 5 * time.Second
	if out, err := cmd.CombinedOutput(); err != nil {
		logln("codex: its unelevated Windows sandbox cannot start a command here, so Codex runs with its sandbox off and sends each command to its reviewer:",
			err, lastNonEmptyLine(string(out)))
		return false
	}
	return true
})
