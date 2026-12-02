package main

import "runtime"

// Codex's command sandbox on Orbit Cloud.
//
// An Orbit Cloud runner Pod runs under seccomp RuntimeDefault, as a non-root user with no capabilities and
// no_new_privs, so bubblewrap cannot create the user namespace Codex's Linux sandbox is built on (measured
// 2026-12-01 on Codex 0.172.0: read-only and workspace-write both fail, with or without a system bwrap).
// Making it start would mean relaxing the Pod's seccomp and AppArmor profiles on a shared kernel, which
// weakens the boundary between tenants to keep one inside the session.
//
// So on Orbit Cloud the Pod is the sandbox, by design rather than by probing: Codex Auto runs with
// danger-full-access and keeps Auto's approval policy and reviewer, and app-server starts with that as its
// default, so Codex does not look for bubblewrap and has nothing to warn about. The read-only runs (a
// read-only SubAgent, a scheduled CHECK_ONLY check) run the same way rather than not at all (owner,
// 2026-12-01): their commands work, and nothing but their instructions keeps them from writing. There is no file or network
// boundary of Codex's own there; the Pod (deploy/managed-runner/README.md, "Isolation model") is the only
// one, as it is for Chromium's --no-sandbox (browser_supervisor.go). A self-registered runner keeps Codex's
// sandbox.

// codexOnCloud is whether this runner is an Orbit Cloud (managed) Linux runner. A seam for tests.
var codexOnCloud = func() bool { return currentManagedInstance() != nil && runtime.GOOS == "linux" }

// codexCloudSandboxOff is whether Codex runs this mode with its own sandbox off: Auto and the read-only
// runs, on Orbit Cloud.
func codexCloudSandboxOff(permissionMode string) bool {
	return (permissionMode == "auto" || permissionMode == codexReadonlySubagentMode) && codexOnCloud()
}

// appendCodexCloudSandboxConfig makes danger-full-access app-server's default on Orbit Cloud, so its startup
// check does not report a bubblewrap the Pod cannot use. Each thread still names its own sandbox.
func appendCodexCloudSandboxConfig(args []string) []string {
	if !codexOnCloud() {
		return args
	}
	return append(args, "-c", `sandbox_mode="danger-full-access"`)
}
