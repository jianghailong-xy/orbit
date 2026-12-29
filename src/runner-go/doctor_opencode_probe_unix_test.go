//go:build linux || darwin

package main

import (
	"context"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"
)

// `opencode auth list --standalone` waits, without a limit, for a private server it started in a process
// group of its own. The probe's deadline must take that server too: one that hung starting up otherwise
// outlives the CLI, and the engine health refresh leaves one more behind every five minutes.
func TestProbeOpenCodeAuthDeadlineLeavesNoPrivateServer(t *testing.T) {
	pidPath := filepath.Join(t.TempDir(), "server.pid")
	// set -m gives the background job its own process group, as opencode gives its server; dash refuses it.
	bin := writeFakeBin(t, t.TempDir(), providerOpenCode, `[ -n "$BASH_VERSION" ] || exec bash "$0" "$@"
set -m
case "$1" in --version) echo 2.6.4; exit 0 ;; esac
sleep 300 </dev/null >/dev/null 2>&1 &
echo $! > "$SERVER_PID_PATH.new" && mv "$SERVER_PID_PATH.new" "$SERVER_PID_PATH"
wait`)
	t.Setenv("SERVER_PID_PATH", pidPath)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	server := make(chan int, 1)
	go func() { // the deadline, passed as soon as the server is there
		defer cancel()
		for end := time.Now().Add(20 * time.Second); time.Now().Before(end); time.Sleep(5 * time.Millisecond) {
			if out, err := os.ReadFile(pidPath); err == nil {
				pid, _ := strconv.Atoi(strings.TrimSpace(string(out)))
				server <- pid
				return
			}
		}
		server <- 0
	}()
	if auth, noKey := probeOpenCodeAuth(ctx, bin, nil); auth != authUnknown || noKey {
		t.Errorf("a probe cut short read as (%v, %v), want unknown", auth, noKey)
	}
	pid := <-server
	if pid <= 0 {
		t.Fatal("the fake CLI started no server")
	}
	if !processGoneWithin(pid, 5*time.Second) {
		_ = syscall.Kill(pid, syscall.SIGKILL)
		t.Fatalf("private server %d outlived the probe", pid)
	}
}
