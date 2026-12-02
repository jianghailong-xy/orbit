package main

import (
	"encoding/json"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"sync"
)

// Claude Code (measured on 2.1.332) ignores the permissions.allow entries in a folder's
// .claude/settings.json until that folder has been trusted, which normally happens when someone
// accepts the CLI's trust dialog there. It says so on stderr, which a session shows as a red error.
// A workspace Orbit cloned from GitHub has never had that dialog. The owner registering the
// workspace counts as trusting it, so the runner records the trust the dialog would have recorded,
// in the .claude.json of the CLI it is about to start: projects[<dir>].hasTrustDialogAccepted.

// claudeTrustMu serializes this runner's read-modify-write of a .claude.json, so two sessions
// starting together on one account don't drop each other's entry.
var claudeTrustMu sync.Mutex

// claudeConfigJSONPath is the .claude.json a CLI started with env reads: <CLAUDE_CONFIG_DIR>/.claude.json,
// else <HOME>/.claude.json.
func claudeConfigJSONPath(env []string, cwd string) (string, error) {
	if dir := strings.TrimSpace(envValue(env, "CLAUDE_CONFIG_DIR")); dir != "" {
		abs, err := absoluteFrom(cwd, dir)
		if err != nil {
			return "", err
		}
		return filepath.Join(abs, ".claude.json"), nil
	}
	home := strings.TrimSpace(envValue(env, "HOME"))
	if home == "" {
		home = userHome()
	}
	return filepath.Join(home, ".claude.json"), nil
}

// recordClaudeWorkspaceTrust is what spawnClaude calls; the suite's TestMain turns it off, so a test's
// spawn never writes a temp folder into the real ~/.claude.json or a signed-in account's.
var recordClaudeWorkspaceTrust = trustClaudeWorkspace

// trustClaudeWorkspace marks dir trusted for a CLI started with env. A folder already trusted
// leaves the file untouched.
func trustClaudeWorkspace(env []string, dir string) error {
	path, err := claudeConfigJSONPath(env, dir)
	if err != nil {
		return err
	}
	claudeTrustMu.Lock()
	defer claudeTrustMu.Unlock()
	perm := os.FileMode(0o600)
	doc, err := os.ReadFile(path)
	switch {
	case errors.Is(err, fs.ErrNotExist):
		doc = []byte("{}")
	case err != nil:
		return err
	default:
		if info, err := os.Stat(path); err == nil {
			perm = info.Mode().Perm()
		}
	}
	var top map[string]json.RawMessage
	if err := json.Unmarshal(doc, &top); err != nil {
		return err
	}
	if top == nil {
		return errors.New(path + " is not a JSON object")
	}
	projects := map[string]map[string]json.RawMessage{}
	if raw, ok := top["projects"]; ok {
		if err := json.Unmarshal(raw, &projects); err != nil {
			return err
		}
	}
	entry := projects[dir]
	if string(entry["hasTrustDialogAccepted"]) == "true" {
		return nil
	}
	if entry == nil {
		entry = map[string]json.RawMessage{}
	}
	entry["hasTrustDialogAccepted"] = json.RawMessage("true")
	projects[dir] = entry
	raw, err := json.Marshal(projects)
	if err != nil {
		return err
	}
	top["projects"] = raw
	out, err := json.MarshalIndent(top, "", "  ")
	if err != nil {
		return err
	}
	return writeFileAtomically(path, append(out, '\n'), perm)
}
