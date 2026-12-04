package main

import (
	"path/filepath"
	"regexp"
	"strings"
)

// A run its schedule's condition started (docs/condition-triggers-design.md §7; the claim's agent.conditionRun, which
// a SubAgent's exec carries too). Nobody attends it, so it raises no card: the control plane's approval door answers
// every request of it at once, allowing the schedule's diagnostic commands and refusing anything else. The door
// only hears what the engine asks about, so on Claude Code everything that would answer for it is closed:
//
//   - the mode: the control plane claims such a run in Default, never Auto, where bgGuardDecision's "allow" and
//     Claude Code's classifier ran a command the schedule does not list (production proof 2026-12-03). In Default
//     this runner's hook gives no verdict (hook_bg_guard.go), and a command Claude Code does not judge read-only asks.
//   - the workspace's Always-allow rules: the control plane exports none of them to such a run.
//   - Claude Code's own settings files, which is the runner's part: permissions.allow in the checkout's
//     .claude/settings.json and settings.local.json or in the user's settings.json, and a hook there that answers
//     "allow", would run a command before anybody is asked (measured on 2.1.325 for a check-only run,
//     docs/scheduled-tasks-engine-modes.md §10). Such a run loads none of them (--setting-sources ""); the runner's
//     own --settings file still applies, and carries the user settings' env and credential helpers as a check-only
//     run's does (checkOnlyUserSettings).
//
// A CHECK_ONLY run closes the same files already (schedule_check_only.go); this is the same for a condition's run at
// OPEN_PR and LAND, which keep their other tools and the Orbit CLI. What the engine judges read-only by itself (`ls`,
// `cat`, `git log`, Read, Grep) still runs without being listed: the list holds what would otherwise ask.
// TestRealClaudeConditionRun drives the installed CLI through it with the lists the control plane's claim produces.
//
// Codex, Antigravity and DeepSeek Harness (condition guards G6). The control plane claims such a run in Default on them
// too, with none of the workspace's Always-allow rules, on every path that sets the engine's mode; what is left is the
// runner's:
//
//   - DeepSeek Harness: its file sandbox confines writes but not the network, so in Default a command that only reads
//     here, or acts on another system, runs unasked. In such a run Orbit's tool gate asks before every shell command
//     (dshToolGatePlugin's everyCommand), and the bridge hands the ask to the approval door.
//   - Codex: in Default it asks about every command (0.173: `ls` too) and every edit, except one an exec-policy rule
//     allows, which runs with no ask at all: a `.rules` file under the Codex home's rules/ (the account's own, where
//     Codex's "always allow" writes), or under .codex/rules/ in the checkout or a folder above it, which Codex reads
//     because it marks every session's folder trusted (measured on 0.173). App-server has no switch to leave them
//     out, so such a run does not start while one is there (codexConditionRunRulesRefusal), and says which.
//   - Antigravity: nothing; in Default every command asks through Orbit's hook, which allows only what its policy's
//     allow list names, and the claim names no workspace rule there. A hook or setting in the checkout stops the
//     session before it starts (verifyAntigravityApprovalGate).
//
// On all three a read-only SubAgent of such a run keeps Default rather than its engine's read-only setup
// (conditionRunHoldsChild): Codex's read-only sandbox runs every command unasked, and on Orbit Cloud with no sandbox at
// all, and agy's Plan has no Orbit hook.
//
// The runner advertises conditionRunHeldCapabilityV1, and the control plane starts a condition run on Codex or
// DeepSeek Harness only on a runner that does (schedule-start-check.ts): an older one would leave the commands above
// running past the door.
const conditionRunHeldCapabilityV1 = "condition-run-held/v1"

// codexConditionRunRulesRefusal says why a condition run may not start Codex here, or "": the exec-policy rules Codex
// would load and apply before asking anybody. codexHome is the CODEX_HOME the session runs with; execDir its working
// directory. The system folder /etc/codex is read too, as Codex's own config layer (not measured).
func codexConditionRunRulesRefusal(codexHome, execDir string) string {
	dirs := []string{filepath.Join(codexHome, "rules"), filepath.Join(string(filepath.Separator), "etc", "codex", "rules")}
	for dir := filepath.Clean(execDir); ; dir = filepath.Dir(dir) {
		dirs = append(dirs, filepath.Join(dir, ".codex", "rules"))
		if filepath.Dir(dir) == dir {
			break
		}
	}
	var found []string
	for _, dir := range dirs {
		matches, _ := filepath.Glob(filepath.Join(dir, "*.rules"))
		found = append(found, matches...)
	}
	if len(found) == 0 {
		return ""
	}
	return "Not started: this run was started by its schedule's condition, and may run only the diagnostic commands its " +
		"owner approved. Codex would run a command these exec-policy rules allow without asking anybody: " +
		strings.Join(found, ", ") + ". Move them out of the way, or run the schedule on another engine."
}

// codexConditionRunRulesRefusalFor is codexConditionRunRulesRefusal for the environment Codex is started with.
func codexConditionRunRulesRefusalFor(processEnv []string, execDir string) string {
	home, err := effectiveCodexHome(processEnv, execDir)
	if err != nil {
		return "Not started: this run was started by its schedule's condition, and Orbit could not tell which Codex home " +
			"it would run with (" + err.Error() + "), so not which exec-policy rules Codex would apply."
	}
	return codexConditionRunRulesRefusal(home, execDir)
}

// codexShellWrapper is the form Codex 0.173 asks about a command in: `/bin/bash -lc 'ceph df'`, one shell run with
// -lc or -c and one argument, single-quoted (a quote inside written '\”) or one plain word.
var codexShellWrapper = regexp.MustCompile(`^(?:/(?:usr/)?bin/)?(?:bash|sh|zsh)\s+-l?c\s+(?:'((?:[^']|'\\'')*)'|([^\s'"\\$` + "`" + `;|&<>()]+))$`)

// codexConditionRunCommand is the command a condition run's Codex request asks the approval door about: the one
// argument of Codex's shell wrapper, unquoted, or the command line as Codex sent it when it is in no such wrapper.
// The door matches it exactly against the diagnostic commands, so anything read here differently from what the
// wrapper runs can only fail to match, and be refused.
func codexConditionRunCommand(command string) string {
	line := strings.TrimSpace(command)
	wrapped := codexShellWrapper.FindStringSubmatch(line)
	switch {
	case wrapped == nil:
		return line
	case wrapped[2] != "":
		return wrapped[2]
	}
	return strings.TrimSpace(strings.ReplaceAll(wrapped[1], `'\''`, "'"))
}

// conditionRunHoldsChild reports whether a read-only SubAgent launched from exec on provider serves a condition run on
// an engine that holds one to the approval door (Codex, Antigravity, DeepSeek Harness): it then keeps the server's
// mode, Default, instead of its engine's read-only setup, in which Codex runs every command unasked and agy's Plan has
// no Orbit hook. Claude Code keeps the server's mode anyway; Kimi, OpenCode and Cursor CLI are not held.
func conditionRunHoldsChild(exec AgentExecConfig, provider string) bool {
	if !exec.ConditionRun {
		return false
	}
	switch provider {
	case providerCodex, providerAntigravity, providerDsh:
		return true
	}
	return false
}
