//go:build linux

package main

import (
	"strings"
	"testing"

	"orbit/drive-mount/parent"
)

// In the guest the parent attributes every process (the guest rule), keeps the spool off the tmpfs and the runner's
// volume, and never hands the credential over in the daemon's arguments.
func TestGuestConfig(t *testing.T) {
	cfg := guestConfig("http://orbit.test", "7", "9c31f2d4-0a4b-4c63-8a25-7d2f0b1a3c55", "orbit_drive_mount_secret", "/usr/local/bin/orbit-drive-mount", nil)
	if cfg.PodUID != parent.EveryProcess {
		t.Errorf("attribution: %q, want the guest rule", cfg.PodUID)
	}
	if cfg.Root != "/run/orbit-drive" || cfg.MountPoint() != "/run/orbit-drive/drive" {
		t.Errorf("root %q, mount point %q", cfg.Root, cfg.MountPoint())
	}
	if !strings.HasPrefix(cfg.SpoolDir, guestScratch+"/") {
		t.Errorf("the spool %q is not on the scratch disk", cfg.SpoolDir)
	}
	if cfg.Token != "orbit_drive_mount_secret" {
		t.Errorf("token %q", cfg.Token)
	}
	args := strings.Join(cfg.Args, " ")
	if args != "--server=http://orbit.test --generation=7 --pod-uid=9c31f2d4-0a4b-4c63-8a25-7d2f0b1a3c55" {
		t.Errorf("the daemon's arguments: %s", args)
	}
	if cfg.UID == 0 || cfg.GID == 0 {
		t.Errorf("the daemon runs as %d:%d", cfg.UID, cfg.GID)
	}
	if cfg.StopWait <= 0 || cfg.StopWait > 25e9 {
		t.Errorf("stop wait %v does not fit between the runner's 180 s and the launcher's 210 s", cfg.StopWait)
	}
}
