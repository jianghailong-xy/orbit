//go:build linux || darwin

package main

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// The app-server a session runs on is the process started with the sandbox: its command line names
// unelevated, read from the session's own Codex home.
func TestCodexAppServerOnWindowsIsStartedWithTheUnelevatedSandbox(t *testing.T) {
	codexWindows(t, true)
	t.Setenv("ORBIT_HOME", t.TempDir())
	dir, bin, home := t.TempDir(), t.TempDir(), t.TempDir()
	argsFile := filepath.Join(dir, "args.txt")
	writeFakeBin(t, bin, "codex", `printf '%s\n' "$@" > `+shellQuote(argsFile)+"\nexec cat >/dev/null")
	t.Setenv("PATH", bin+":/usr/bin:/bin")
	job := &ClaimedSession{SessionID: "session-windows-sandbox"}

	app, err := startCodexAppServer(context.Background(), job, dir, dir, append(envWithAgent(job.Agent.Env), "CODEX_HOME="+home),
		func(string, map[string]interface{}) {}, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer app.close()
	if app.windowsSandbox.Mode != "unelevated" {
		t.Errorf("the app-server records sandbox %q, want unelevated", app.windowsSandbox.Mode)
	}
	deadline := time.Now().Add(10 * time.Second)
	for {
		raw, err := os.ReadFile(argsFile)
		if err == nil && strings.Contains(string(raw), "\n") {
			if !strings.Contains(string(raw), "-c\nwindows.sandbox=\"unelevated\"\n") {
				t.Fatalf("codex app-server started with %q, want -c windows.sandbox=\"unelevated\"", raw)
			}
			return
		}
		if time.Now().After(deadline) {
			t.Fatalf("codex never wrote its arguments: %v", err)
		}
		time.Sleep(20 * time.Millisecond)
	}
}
