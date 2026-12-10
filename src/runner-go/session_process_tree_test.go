package main

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"
)

func TestSessionProcessTreeCancellationKillsShellDescendant(t *testing.T) {
	dir := t.TempDir()
	ready := filepath.Join(dir, "ready")
	late := filepath.Join(dir, "late")
	ctx, cancel := context.WithCancel(context.Background())
	cmd := exec.CommandContext(
		ctx,
		agentBash(),
		"-c",
		`(sleep 0.3; printf late > "$2") & printf ready > "$1"; wait`,
		"bash",
		ready,
		late,
	)
	configureSessionProcessTree(cmd)
	if err := startSessionProcessTree(cmd); err != nil {
		t.Fatal(err)
	}
	deadline := time.Now().Add(5 * time.Second) // Git Bash on Windows starts slower than a Unix shell
	for {
		if _, err := os.Stat(ready); err == nil {
			break
		}
		if time.Now().After(deadline) {
			cancel()
			_ = waitSessionProcessTree(cmd)
			t.Fatal("shell descendant did not start")
		}
		time.Sleep(5 * time.Millisecond)
	}
	cancel()
	_ = waitSessionProcessTree(cmd)
	time.Sleep(400 * time.Millisecond)
	if _, err := os.Stat(late); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("shell descendant survived supervisor cancellation: %v", err)
	}
}

func TestSessionProcessTreeWaitKillsDescendantAfterLeaderExit(t *testing.T) {
	dir := t.TempDir()
	late := filepath.Join(dir, "late")
	cmd := exec.CommandContext(
		context.Background(),
		agentBash(),
		"-c",
		`(sleep 0.3; printf late > "$1") & exit 0`,
		"bash",
		late,
	)
	configureSessionProcessTree(cmd)
	if err := startSessionProcessTree(cmd); err != nil {
		t.Fatal(err)
	}
	if err := waitSessionProcessTree(cmd); err != nil {
		t.Fatal(err)
	}
	time.Sleep(400 * time.Millisecond)
	if _, err := os.Stat(late); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("shell descendant survived normal group-leader exit: %v", err)
	}
}

func TestSessionProcessTreeDetachedKillsShellDescendant(t *testing.T) {
	dir := t.TempDir()
	ready := filepath.Join(dir, "ready")
	late := filepath.Join(dir, "late")
	ctx, cancel := context.WithCancel(context.Background())
	cmd := exec.CommandContext(
		ctx,
		agentBash(),
		"-c",
		`(sleep 0.3; printf late > "$2") & printf ready > "$1"; wait`,
		"bash",
		ready,
		late,
	)
	configureSessionProcessTree(cmd)
	detachControllingTerminal(cmd)
	if err := startSessionProcessTree(cmd); err != nil {
		t.Fatal(err)
	}
	deadline := time.Now().Add(5 * time.Second)
	for {
		if _, err := os.Stat(ready); err == nil {
			break
		}
		if time.Now().After(deadline) {
			cancel()
			_ = waitSessionProcessTree(cmd)
			t.Fatal("shell descendant did not start")
		}
		time.Sleep(5 * time.Millisecond)
	}
	cancel()
	_ = waitSessionProcessTree(cmd)
	time.Sleep(400 * time.Millisecond)
	if _, err := os.Stat(late); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("shell descendant survived detached cancellation: %v", err)
	}
}
