//go:build windows

package main

import "testing"

func TestMountWindowsRefusal(t *testing.T) {
	s := &bgJobService{}
	for _, op := range []string{mountCheckOp, "sandbox_mount", mountConfigOp} {
		if _, err := s.mountOperation(op, map[string]any{"id": "sbx-win", "mount": mountRW}); err == nil || err.Error() != "Mounts from a Windows machine wait for the Windows runner's release." {
			t.Errorf("%s: %v", op, err)
		}
	}
}
