package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)

func readClaudeProjects(t *testing.T, path string) (map[string]json.RawMessage, map[string]map[string]interface{}) {
	t.Helper()
	b, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	var top map[string]json.RawMessage
	if err := json.Unmarshal(b, &top); err != nil {
		t.Fatal(err)
	}
	var projects map[string]map[string]interface{}
	if err := json.Unmarshal(top["projects"], &projects); err != nil {
		t.Fatal(err)
	}
	return top, projects
}

// An account's .claude.json gains the trust, and keeps the login, the other projects and the folder's
// own entry as they were.
func TestTrustClaudeWorkspaceInAccountConfig(t *testing.T) {
	acct := t.TempDir()
	path := filepath.Join(acct, ".claude.json")
	doc := `{"numStartups": 3, "oauthAccount": {"accountUuid": "u1", "emailAddress": "me@example.com"},
  "projects": {"/other": {"hasTrustDialogAccepted": false}, "/root/repo": {"allowedTools": ["Bash"], "lastCost": 1.5}}}`
	if err := os.WriteFile(path, []byte(doc), 0o600); err != nil {
		t.Fatal(err)
	}
	env := []string{"HOME=" + t.TempDir(), "CLAUDE_CONFIG_DIR=" + acct}
	if err := trustClaudeWorkspace(env, "/root/repo"); err != nil {
		t.Fatal(err)
	}
	top, projects := readClaudeProjects(t, path)
	if projects["/root/repo"]["hasTrustDialogAccepted"] != true || projects["/root/repo"]["lastCost"] != 1.5 ||
		len(projects["/root/repo"]["allowedTools"].([]interface{})) != 1 {
		t.Fatalf("/root/repo = %v", projects["/root/repo"])
	}
	if projects["/other"]["hasTrustDialogAccepted"] != false {
		t.Fatalf("/other = %v", projects["/other"])
	}
	if string(top["numStartups"]) != "3" || len(top["oauthAccount"]) == 0 {
		t.Fatalf("top = %s", top)
	}
	if info, _ := os.Stat(path); info.Mode().Perm() != 0o600 {
		t.Fatalf("perm = %v", info.Mode().Perm())
	}

	// Trusted already: nothing is written (an atomic write would put a new file in its place).
	first, _ := os.Stat(path)
	if err := trustClaudeWorkspace(env, "/root/repo"); err != nil {
		t.Fatal(err)
	}
	if second, _ := os.Stat(path); !os.SameFile(first, second) {
		t.Fatal("a folder already trusted was written again")
	}
}

// With no CLAUDE_CONFIG_DIR the CLI reads $HOME/.claude.json, which is created when it is not there yet.
func TestTrustClaudeWorkspaceInDefaultConfig(t *testing.T) {
	home := t.TempDir()
	if err := trustClaudeWorkspace([]string{"HOME=" + home}, "/srv/ws"); err != nil {
		t.Fatal(err)
	}
	_, projects := readClaudeProjects(t, filepath.Join(home, ".claude.json"))
	if projects["/srv/ws"]["hasTrustDialogAccepted"] != true {
		t.Fatalf("projects = %v", projects)
	}
}
