//go:build !(linux || darwin)

package main

// TestMain (fake_claude_test.go) re-enters the binary as the scripted `agy acp` of
// antigravity_acp_guard_test.go, which builds only on linux and darwin. Elsewhere the hook never fires.

const fakeAgyACPDirEnv = "ORBIT_FAKE_AGY_ACP_DIR"

func runFakeAgyACP(dir string) int { return 0 }
