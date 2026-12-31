package main

import (
	"context"
	"os"
	"path/filepath"
	"runtime"
	"testing"
)

// The login shell's profile decides PATH, so the test's own profile puts one stand-in tool on it.
func TestHostToolsAreWhatTheLoginShellFinds(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("writes a POSIX profile and stand-in programs")
	}
	home := t.TempDir()
	bin := filepath.Join(home, "bin")
	if err := os.Mkdir(bin, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(bin, "swift"), []byte("#!/bin/sh\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	// Only bin: whether this machine has redis-server is not the test's to say.
	profile := "PATH=" + bin + "\nexport ANDROID_HOME=" + home + "\necho a greeting\n"
	if err := os.WriteFile(filepath.Join(home, ".bash_profile"), []byte(profile), 0o644); err != nil {
		t.Fatal(err)
	}
	t.Setenv("HOME", home)
	t.Setenv("ANDROID_HOME", "")

	found := lookupHostTools(context.Background())
	if len(found) != len(hostToolNames)+2 {
		t.Fatalf("every tool is answered for, got %v", found)
	}
	if !found["swift"] || !found["android-home"] {
		t.Errorf("the profile's swift and ANDROID_HOME were not found: %v", found)
	}
	if found["redis-server"] || (runtime.GOOS != "darwin" && found["xcode"]) {
		t.Errorf("a tool that is not there was found: %v", found)
	}
}

func TestAHostToolsLookupThatDoesNotEndSaysNothing(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if found := lookupHostTools(ctx); found != nil {
		t.Errorf("a lookup that did not run answered %v", found)
	}
}
