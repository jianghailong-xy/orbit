package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// The command a condition run's Codex request hands the approval door: what Codex's shell wrapper runs, unquoted,
// and anything else as it came, so that only an exact match of the owner's list is allowed (condition_run.go).
func TestCodexConditionRunCommandIsWhatTheWrapperRuns(t *testing.T) {
	for _, tc := range []struct{ in, want string }{
		{`/bin/bash -lc 'touch condition-run-granted.marker'`, "touch condition-run-granted.marker"},
		{`/usr/bin/bash -c 'ceph df'`, "ceph df"},
		{`bash -lc uptime`, "uptime"},
		{`/bin/bash -lc 'echo '\''a b'\'''`, "echo 'a b'"},
		{`  ceph health detail  `, "ceph health detail"},
		// Not one shell and one argument: passed as it came, which no list entry written as a plain command matches.
		{`/bin/bash -lc 'ceph df' && touch x`, `/bin/bash -lc 'ceph df' && touch x`},
		{`/bin/bash -lc ceph df`, `/bin/bash -lc ceph df`},
		{`/bin/bash -lc $(touch x)`, `/bin/bash -lc $(touch x)`},
		{`python -c 'ceph df'`, `python -c 'ceph df'`},
	} {
		if got := codexConditionRunCommand(tc.in); got != tc.want {
			t.Errorf("codexConditionRunCommand(%q) = %q, want %q", tc.in, got, tc.want)
		}
	}
}

// A condition run does not start Codex while an exec-policy rules file Codex would apply is in its home's rules/ or
// in .codex/rules/ of its folder or one above it; the refusal names each file.
func TestCodexConditionRunRulesRefusalNamesTheRulesCodexWouldApply(t *testing.T) {
	if matches, _ := filepath.Glob("/etc/codex/rules/*.rules"); len(matches) > 0 {
		t.Skipf("this machine has system Codex rules %v", matches)
	}
	home, root := t.TempDir(), t.TempDir()
	work := filepath.Join(root, "repo", "sub")
	if err := os.MkdirAll(work, 0o755); err != nil {
		t.Fatal(err)
	}
	if got := codexConditionRunRulesRefusal(home, work); got != "" {
		t.Fatalf("with no rules anywhere the run was refused: %s", got)
	}
	// A file that is not a .rules file is not read by Codex as a rule.
	if err := os.MkdirAll(filepath.Join(home, "rules"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(home, "rules", "notes.txt"), []byte("x"), 0o644); err != nil {
		t.Fatal(err)
	}
	if got := codexConditionRunRulesRefusal(home, work); got != "" {
		t.Fatalf("a non-.rules file refused the run: %s", got)
	}
	homeRule := filepath.Join(home, "rules", "default.rules")
	checkoutRule := filepath.Join(root, "repo", ".codex", "rules", "allow.rules")
	for _, path := range []string{homeRule, checkoutRule} {
		if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(`prefix_rule(pattern=["touch"], decision="allow")`+"\n"), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	got := codexConditionRunRulesRefusal(home, work)
	if !strings.HasPrefix(got, "Not started: this run was started by its schedule's condition") ||
		!strings.Contains(got, homeRule) || !strings.Contains(got, checkoutRule) {
		t.Fatalf("the refusal does not name both rules files: %q", got)
	}
}

// A read-only SubAgent of a condition run keeps the server's Default on Codex, Antigravity and DeepSeek Harness, where
// every command it runs reaches the approval door; elsewhere, and outside a condition run, it is in its engine's
// read-only setup (plan) as before. Its edits are refused either way.
func TestConditionRunReadonlySubagentKeepsDefaultOnTheHeldEngines(t *testing.T) {
	parent := &ClaimedSession{SessionID: "s1", Agent: AgentExecConfig{PermissionMode: "default", ConditionRun: true}}
	def := subagentDefinition{Name: "explore", Readonly: true}
	for _, tc := range []struct {
		provider     string
		conditionRun bool
		want         string
	}{
		{providerCodex, true, "default"}, {providerAntigravity, true, "default"}, {providerDsh, true, "default"},
		{providerKimi, true, "plan"}, {providerOpenCode, true, "plan"}, {providerCursor, true, "plan"},
		{providerCodex, false, "plan"}, {providerAntigravity, false, "plan"}, {providerDsh, false, "plan"},
	} {
		exec := AgentExecConfig{Provider: tc.provider, PermissionMode: "default", ConditionRun: tc.conditionRun}
		child := subagentChildJob(parent, exec, def, "run-1", tc.provider, "")
		if child.Agent.PermissionMode != tc.want || !child.readonlySubagent {
			t.Errorf("%s (condition run %v): mode %q, read-only %v; want %q, read-only",
				tc.provider, tc.conditionRun, child.Agent.PermissionMode, child.readonlySubagent, tc.want)
		}
		if !readonlySubagentRefusesEdit(child, "Edit") {
			t.Errorf("%s (condition run %v): a read-only SubAgent's edit is not refused", tc.provider, tc.conditionRun)
		}
	}
}
