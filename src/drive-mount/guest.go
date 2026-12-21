//go:build linux

package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"log"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	"orbit/drive-mount/parent"
)

// A VM runner's guest has one drive, and its places are fixed (docs/cloud-runner-microvm-contract.md §4, §8):
//
//   - the parent directory the runner and its sandboxes know, /run/orbit-drive, on the guest's tmpfs: the credential
//     the guest's init copied there from the config disk (root, 0400), drive/, errors.log and status.json;
//   - the scratch disk, which the guest's init formats at every boot and mounts at /var/lib/orbit-drive: the spool and
//     the chunk cache, and unsent/, bound at /run/orbit-drive/unsent. Never the runner's volume (§5.3 of the Drive
//     design), and never the tmpfs, whose every byte is guest memory.
const (
	guestRoot      = "/run/orbit-drive"
	guestTokenFile = guestRoot + "/token"
	guestScratch   = "/var/lib/orbit-drive"
	guestSpool     = guestScratch + "/spool"
	guestUnsent    = guestScratch + "/unsent"
	// The daemon's open writes get this long to commit once the runner has stopped. The guest's init gives the runner
	// 180 s and the launcher gives the guest 210 s (the contract §1).
	guestStopWait = 20 * time.Second
	// The daemon's uid: the guest has one drive, so it needs no uid per runner as a node does.
	guestDaemonUID = 65532
)

// guestConfig is the parent of a VM runner's drive. Attribution follows the guest rule: every process in the guest is
// this runner's, so there is no Pod cgroup to check (the daemon still presents the Pod UID to the door).
func guestConfig(server, generation, podUID, token, daemon string, logger *log.Logger) parent.Config {
	return parent.Config{
		Root: guestRoot, SpoolDir: guestSpool, Daemon: daemon, Token: token,
		Args: []string{"--server=" + server, "--generation=" + generation, "--pod-uid=" + podUID},
		UID:  guestDaemonUID, GID: guestDaemonUID, PodUID: parent.EveryProcess, StopWait: guestStopWait, Log: logger,
	}
}

func guest(args []string) int {
	flags := flag.NewFlagSet("guest", flag.ExitOnError)
	server := flags.String("server", "", "the Orbit server's root URL (the runner's)")
	generation := flags.String("generation", "", "the managed-runner generation the credential was issued for")
	podUID := flags.String("pod-uid", "", "the VM runner Pod's UID")
	_ = flags.Parse(args)
	logger := log.New(os.Stderr, "orbit-drive-mount: ", log.LstdFlags)
	if os.Geteuid() != 0 {
		logger.Print("guest must run as root: it opens /dev/fuse and mounts")
		return 2
	}
	if *server == "" || *generation == "" || *podUID == "" {
		logger.Print("--server, --generation and --pod-uid are required")
		return 2
	}
	data, err := os.ReadFile(guestTokenFile)
	token := strings.TrimSpace(string(data))
	if err != nil || token == "" {
		logger.Printf("no mount credential in %s: %v", guestTokenFile, err)
		return 2
	}
	if !parent.Mounted(guestScratch) {
		logger.Printf("the scratch disk is not mounted at %s: the spool has nowhere to go", guestScratch)
		return 2
	}
	if err := prepareGuest(); err != nil {
		logger.Printf("%v", err)
		return 1
	}
	self, err := os.Executable()
	if err != nil {
		logger.Printf("%v", err)
		return 1
	}
	ctx, cancel := signal.NotifyContext(context.Background(), syscall.SIGTERM, syscall.SIGINT)
	defer cancel()
	err = parent.Run(ctx, guestConfig(*server, *generation, *podUID, token, self, logger))
	if err != nil && !errors.Is(err, context.Canceled) {
		logger.Printf("%v", err)
		return 1
	}
	return 0
}

// prepareGuest mounts fusectl, for the watchdog's abort of a frozen daemon, and binds unsent/ from the scratch disk
// into the parent directory. Both stay when this parent dies, and the next one finds them.
func prepareGuest() error {
	if !parent.Mounted("/sys/fs/fuse/connections") {
		if err := syscall.Mount("fusectl", "/sys/fs/fuse/connections", "fusectl", syscall.MS_NOSUID|syscall.MS_NODEV|syscall.MS_NOEXEC, ""); err != nil {
			return fmt.Errorf("fusectl: %w", err)
		}
	}
	shown := filepath.Join(guestRoot, "unsent")
	if parent.Mounted(shown) {
		return nil
	}
	for _, dir := range []string{guestUnsent, shown} {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			return err
		}
	}
	if err := syscall.Mount(guestUnsent, shown, "", syscall.MS_BIND, ""); err != nil {
		return fmt.Errorf("unsent/: %w", err)
	}
	const flags = syscall.MS_REMOUNT | syscall.MS_BIND | syscall.MS_NOSUID | syscall.MS_NODEV | syscall.MS_NOEXEC
	if err := syscall.Mount("", shown, "", flags, ""); err != nil {
		return fmt.Errorf("unsent/: %w", err)
	}
	return nil
}
