//go:build windows

package main

import (
	"os"
	"path/filepath"
	"testing"

	"orbit/mountfs"
)

func TestWindowsRunnerServesWorktreeMount(t *testing.T) {
	relay := newMountTestRelay(t)
	configureCLITestRunner(t, relay.srv.URL)
	wt := sessionWorktree(t, "sWinMount")
	s, _ := relay.service(t, wt, t.TempDir())
	args := map[string]any{"id": testSandbox, "mount": mountRW}
	if _, err := s.mountOperation("sandbox_mount", args); err != nil {
		t.Fatal(err)
	}
	peer := relay.next(t)
	reply := peer.reply(t, &mountfs.Message{
		Type: mountfs.MsgTypeRequest, Op: mountfs.OpWrite, ID: 2, Floor: 2,
		Body: &mountfs.RequestBody{Path: mountfs.Path{"work.txt"}, Offset: 0, Data: []byte("WIN")},
	})
	if reply.Errno != 0 {
		t.Fatalf("write returned errno %d", reply.Errno)
	}
	data, err := os.ReadFile(filepath.Join(wt.Path, "work.txt"))
	if err != nil || string(data) != "WIN session's whole output\n" {
		t.Fatalf("worktree after mounted write: %q, %v", data, err)
	}
	if _, err := s.mountOperation("sandbox_unmount", args); err != nil {
		t.Fatal(err)
	}
}
