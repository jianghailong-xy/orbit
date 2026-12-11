package main

import "strings"

// allPermissionModes is every mode a session can be created with, in the order the pickers show
// them. Mirrors PermissionMode in shared/enums.ts.
var allPermissionModes = []string{
	"default",
	"acceptEdits",
	"plan",
	"auto",
	"dontAsk",
	"bypassPermissions",
}

// rootRefusedPermissionModes are the modes claude will not run when its process is root: it prints
// "--dangerously-skip-permissions cannot be used with root/sudo privileges for security reasons"
// and exits inside its own startup, before any stream-json message, so the session dies on its
// first turn having produced nothing. Mirrors ROOT_REFUSED_PERMISSION_MODES in
// shared/permissionSemantics.ts. Every other mode starts normally as root, which is why this is one
// entry and not "the unsafe ones".
var rootRefusedPermissionModes = map[string]bool{"bypassPermissions": true}

// offeredPermissionModesFor is allPermissionModes minus what the machine cannot run.
//
// This is what the CLI help and the MCP tool schema advertise, and advertising is the point: the
// failure this closes was an agent reading `bypassPermissions` out of the session_create enum on a
// root runner and picking it, which is the one mode that could not work there. A model chooses from
// what it is shown, so a mode the machine refuses has no business being in the list.
//
// Deliberately NOT a local rejection of the flag as well. The mode is checked server-side, where the
// TARGET runner is known — an agent on a root runner may legitimately spawn a session on a non-root
// one, and only the control plane can tell. This narrows what gets suggested; it does not decide.
func offeredPermissionModesFor(root bool) []string {
	if !root {
		return allPermissionModes
	}
	out := make([]string, 0, len(allPermissionModes))
	for _, mode := range allPermissionModes {
		if !rootRefusedPermissionModes[mode] {
			out = append(out, mode)
		}
	}
	return out
}

// antigravityPermissionArgs is the legacy headless (--print) path for passing an Orbit permission
// mode to agy, whose headless mode cannot ask anyone by itself (the ACP driver uses agyACPModeID
// instead). What needs approval is granted up front — by these flags, or by an allow rule in its
// settings (antigravitySettings) — or refused on the spot (docs/antigravity-runtime-contract.md
// §5.1). Default and Accept Edits are where a person is asked instead, through Orbit's approval
// hook, and that takes --dangerously-skip-permissions: under any other flag agy refuses before the
// hook's answer counts (§5.4). gated says the hook has been confirmed in force for this process
// (installAntigravityApprovalGate); without it those two modes keep agy's own refusal, so a gate
// that is not there can never become a flag that lets everything through. Bypass needs nothing
// special under root, unlike claude.
func antigravityPermissionArgs(mode string, gated bool) []string {
	switch strings.TrimSpace(mode) {
	case "plan":
		return []string{"--mode", "plan"}
	case "acceptEdits":
		if gated {
			return []string{"--dangerously-skip-permissions"}
		}
		return []string{"--mode", "accept-edits"}
	case "default":
		if gated {
			return []string{"--dangerously-skip-permissions"}
		}
	case "auto", "bypassPermissions":
		return []string{"--dangerously-skip-permissions"}
	}
	return nil
}

// cursorPermissionArgs is what a permission mode adds to `agent acp` (docs/cursor-runtime-contract.md
// §5.4, §16.5). Every mode switches off the checkout's own .cursor/cli.json, whose allowlist Cursor CLI
// would otherwise apply over Orbit's (§7.2) and whose invalid copy would keep the process from starting
// at all (§2.1); Bypass adds --force, under which nothing asks. The rest of a mode is how the runner
// answers Cursor CLI's requests and the session mode it sets (cursorPermissionPolicyFor): a process keeps
// its flags, so a session whose mode changes them starts a new one.
func cursorPermissionArgs(mode string) []string {
	if strings.TrimSpace(mode) == "bypassPermissions" {
		return []string{"--force", "--disable-project-configs"}
	}
	return []string{"--disable-project-configs"}
}

// antigravityGuardedMode is every mode in which Orbit or agy reviews actions: all but
// bypassPermissions (Auto is now reviewed by Orbit under ACP accept-edits).
func antigravityGuardedMode(mode string) bool {
	return strings.TrimSpace(mode) != "bypassPermissions"
}

// offeredPermissionModes answers for THIS process, which is the right scope for both callers: the
// MCP server and the `orbit` CLI both run as children of the session, so their euid is the euid
// claude was spawned with.
func offeredPermissionModes() []string { return offeredPermissionModesFor(runsAsRoot) }

// permissionModeFlagSpec renders the modes as `orbit capabilities` documents a closed flag:
// "--permission-mode <default|acceptEdits|...>".
func permissionModeFlagSpec() string {
	return "--permission-mode <" + strings.Join(offeredPermissionModes(), "|") + ">"
}

// permissionModeProse renders them for prose help: "a, b or c".
func permissionModeProse() string {
	modes := offeredPermissionModes()
	if len(modes) < 2 {
		return strings.Join(modes, "")
	}
	return strings.Join(modes[:len(modes)-1], ", ") + " or " + modes[len(modes)-1]
}

// rootWithheldPermissionModeNote explains an absence, so neither a human reading --help nor a model
// reading the tool schema has to guess why a mode it has seen elsewhere is missing here. Empty when
// nothing is withheld.
func rootWithheldPermissionModeNote() string {
	if !runsAsRoot {
		return ""
	}
	return "This runner is deployed as root, so \"bypassPermissions\" is not offered: " +
		"claude refuses it under root and the session would exit before its first turn. " +
		"For unattended work that has to run commands, use \"auto\". " +
		"\"dontAsk\" never asks either, but it refuses anything not already approved."
}

// rootWithheldPermissionModeNoteBlock is the same note as its own paragraph in `--help`, or nothing
// at all when no mode is withheld — so the ordinary help text is byte-for-byte what it always was.
func rootWithheldPermissionModeNoteBlock() string {
	note := rootWithheldPermissionModeNote()
	if note == "" {
		return ""
	}
	return "\n" + note + "\n"
}
