package main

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
