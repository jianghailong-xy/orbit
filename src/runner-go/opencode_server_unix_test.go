//go:build linux || darwin

package main

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"syscall"
	"testing"
	"time"
)

func init() {
	spawnFakeEscapedDescendant = func(fusePath, leakPath string) {
		fuse := `i=0; while [ ! -f "$FUSE_PATH" ] && [ $i -lt 3000 ]; do i=$((i+1)); sleep 0.02; done
if [ -f "$FUSE_PATH" ]; then printf leaked > "$LEAK_PATH"; fi`
		cmd := exec.Command("sh", "-c", fuse)
		cmd.Env = append(os.Environ(), "FUSE_PATH="+fusePath, "LEAK_PATH="+leakPath)
		cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
		_ = cmd.Start()
	}
}

func TestOpenCode2ServerOwnsProcessGroupAndReapsEscapedDescendantOnCancel(t *testing.T) {
	binDir := t.TempDir()
	writeFakeOpenCode2Bin(t, binDir)
	t.Setenv("PATH", binDir+string(os.PathListSeparator)+os.Getenv("PATH"))

	execDir, scratchDir, stateDir := t.TempDir(), t.TempDir(), t.TempDir()
	fusePath := filepath.Join(stateDir, "fuse")
	leakPath := filepath.Join(stateDir, "leaked")

	api, inbox := startScriptedInboxServer(t, "sess-pgid")
	completed := make(chan TurnCompleteRequest, 4)

	ctx, cancel := context.WithCancel(context.Background())
	shutdownCtx, stop := context.WithCancel(context.Background())
	defer stop()

	job := &ClaimedSession{
		SessionID: "sess-pgid",
		Agent: AgentExecConfig{
			Env: map[string]string{
				"FAKE_STATE_DIR":          stateDir,
				"FAKE_SERVE_ESCAPED_FUSE": fusePath,
				"FAKE_SERVE_ESCAPED_LEAK": leakPath,
			},
		},
	}
	done := make(chan struct{})
	go func() {
		defer close(done)
		runOpenCodeSessionProcess(
			ctx, shutdownCtx, NewTransport(api.URL, "token"),
			job, "", execDir, scratchDir,
			func(string, map[string]interface{}) {},
			func(string, string, map[string]interface{}) {},
			func(string) {}, false, nil,
			func(req TurnCompleteRequest, _ ...context.Context) error { completed <- req; return nil },
			func(context.Context) bool { return true },
			func(error) {},
		)
	}()

	inbox <- RunInboxResponse{TurnID: "t1", Kind: "message", Content: "hello"}
	c1 := <-completed
	if c1.Status != stSucceeded {
		t.Fatalf("turn 1 = %#v", c1)
	}

	pids := readFakeServePIDs(t, stateDir)
	if len(pids) != 1 {
		t.Fatalf("serve pids = %v, want 1", pids)
	}
	serverPID := pids[0]
	pgid, err := syscall.Getpgid(serverPID)
	if err != nil {
		t.Fatalf("Getpgid(%d): %v", serverPID, err)
	}
	myPGID, _ := syscall.Getpgid(os.Getpid())
	if pgid != serverPID || pgid == myPGID {
		t.Fatalf("server pgid = %d (pid=%d, runner pgid=%d), want server leading its own process group", pgid, serverPID, myPGID)
	}

	cancel()
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("session did not exit after cancel")
	}
	waitForPIDDead(t, serverPID, "opencode serve")

	// Light the fuse only after session teardown has returned; if the escaped setsid
	// descendant survived, it writes leakPath within 20ms.
	if err := os.WriteFile(fusePath, []byte("go"), 0o600); err != nil {
		t.Fatal(err)
	}
	time.Sleep(300 * time.Millisecond)
	if _, err := os.Stat(leakPath); !os.IsNotExist(err) {
		t.Fatalf("escaped descendant survived opencode serve teardown; stat err = %v", err)
	}
}
