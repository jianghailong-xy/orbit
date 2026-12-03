package main

import (
	"context"
	"encoding/json"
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

// codexWindowsSandboxGitNote tells Codex what its Windows sandbox does to Git. Codex write-protects the Git
// directory of the checkout a command runs in, and on Windows that outweighs the grant of the repository's
// .git that lets a sandboxed `git add` through on Linux: it fails with "Permission denied" on index.lock.
// Asked to commit its work, Codex then reported the change uncommitted rather than ask to run the command
// outside the sandbox, which its reviewer allows (measured 2026-12-03 on 0.173.0).
const codexWindowsSandboxGitNote = "This session's commands run in Codex's Windows sandbox, which cannot write this checkout's Git files " +
	"(its index, HEAD and refs). A Git command that writes, such as git add, git commit, git merge, git rebase, git stash " +
	"or git checkout, fails there with \"Permission denied\". Run such a command with escalated sandbox permissions from the " +
	"start. If one has already failed that way, run it again with escalated permissions rather than leaving the work uncommitted."

// gitNote is that note for a turn whose commands run in the sandbox: Auto, with a sandbox on.
func (s codexWindowsSandbox) gitNote(permissionMode string) string {
	if s.Mode == "" || s.Mode == codexWindowsSandboxOff || permissionMode != "auto" {
		return ""
	}
	return codexWindowsSandboxGitNote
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

// One sandbox identity for every session-local Codex home.
//
// The unelevated sandbox lets a command write a directory by granting it to a SID Codex makes up for that
// directory, and keeps the SIDs it has made in its home (cap_sid). A session on a signed-in account runs in
// the account's home, so it finds the SIDs the session before it made. A session with a home of its own (an
// API key, an account pool) starts with none, so each one would grant the directories every session shares
// (the cache root, the repository's .git, the user's Temp) to a new SID, an entry Windows keeps on the
// directory and on everything under it for good (measured 2026-12-03 on 0.173.0: three sessions left three
// on Temp). So those homes start with the SIDs the runner keeps, and hand back the ones they made.

// codexSandboxSIDsFile is where Codex keeps its sandbox SIDs in a Codex home.
const codexSandboxSIDsFile = "cap_sid"

var codexSandboxSIDsMu sync.Mutex

// keptCodexSandboxSIDs is the runner's own copy of them, for the homes it makes.
func keptCodexSandboxSIDs() string {
	return filepath.Join(machineHome(), "codex-windows-sandbox", codexSandboxSIDsFile)
}

// seedCodexSandboxSIDs gives a session-local Codex home the SIDs the runner keeps, before Codex starts in it.
// A home that already has its own keeps them.
func seedCodexSandboxSIDs(home string) {
	if !codexOnWindows() {
		return
	}
	codexSandboxSIDsMu.Lock()
	defer codexSandboxSIDsMu.Unlock()
	path := filepath.Join(home, codexSandboxSIDsFile)
	if _, err := os.Stat(path); err == nil {
		return
	}
	if kept, err := os.ReadFile(keptCodexSandboxSIDs()); err == nil {
		_ = writeFileAtomically(path, kept, 0o600)
	}
}

// keepCodexSandboxSIDs adds what a session-local Codex home made to the SIDs the runner keeps, once its
// Codex has ended. A SID the runner already keeps for a directory stays, and one for a directory that is gone
// (a session's checkout, its uploads) is dropped. A file this cannot read as Codex wrote it on 0.173.0 is left
// where it is: its session's SIDs are then made again by the next.
func keepCodexSandboxSIDs(home string) {
	if !codexOnWindows() {
		return
	}
	codexSandboxSIDsMu.Lock()
	defer codexSandboxSIDsMu.Unlock()
	var made map[string]json.RawMessage
	if raw, err := os.ReadFile(filepath.Join(home, codexSandboxSIDsFile)); err != nil || json.Unmarshal(raw, &made) != nil {
		return
	}
	kept := map[string]json.RawMessage{}
	if raw, err := os.ReadFile(keptCodexSandboxSIDs()); err == nil && json.Unmarshal(raw, &kept) != nil {
		kept = map[string]json.RawMessage{}
	}
	for name, value := range made {
		var byDir map[string]string
		if json.Unmarshal(value, &byDir) != nil {
			// One SID, not a table of them by directory.
			if _, ok := kept[name]; !ok {
				kept[name] = value
			}
			continue
		}
		var keptByDir map[string]string
		if json.Unmarshal(kept[name], &keptByDir) != nil || keptByDir == nil {
			keptByDir = map[string]string{}
		}
		for dir, sid := range byDir {
			if _, ok := keptByDir[dir]; !ok {
				keptByDir[dir] = sid
			}
		}
		for dir := range keptByDir {
			if _, err := os.Stat(filepath.FromSlash(dir)); err != nil {
				delete(keptByDir, dir)
			}
		}
		if merged, err := json.Marshal(keptByDir); err == nil {
			kept[name] = merged
		}
	}
	out, err := json.Marshal(kept)
	if err != nil || ensurePrivateDir(filepath.Dir(keptCodexSandboxSIDs())) != nil {
		return
	}
	_ = writeFileAtomically(keptCodexSandboxSIDs(), out, 0o600)
}
