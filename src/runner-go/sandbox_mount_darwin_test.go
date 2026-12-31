package main

import (
	"os"
	"path/filepath"
	"testing"
)

func TestMountMacRefusalReachesTool(t *testing.T) {
	const reason = "Mounts from a Mac are not supported yet."
	s := &bgJobService{token: "test-token", scratchDir: t.TempDir()}
	dir := shortSocketDir(t)
	sock := filepath.Join(dir, "jobs.sock")
	stop, err := startBgJobService(t.Context(), s, sock, filepath.Join(dir, "token"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(stop)
	t.Setenv(envBgSocket, sock)
	t.Setenv(envBgToken, s.token)
	if _, err := runSandboxTool(nil, "sMac", "sandbox_mount", map[string]any{"id": testSandbox}); err == nil || err.Error() != reason {
		t.Fatalf("sandbox_mount returned %v, want %q", err, reason)
	}
	s.host().mounts.Range(func(_, _ any) bool {
		t.Error("refused mount allocated a mount slot")
		return false
	})
	if _, err := os.Stat(filepath.Join(s.scratchDir, "sandbox-mounts")); !os.IsNotExist(err) {
		t.Fatalf("refused mount wrote state or could not be checked: %v", err)
	}
}
