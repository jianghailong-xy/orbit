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

// What an installer that ends in an error leaves behind is asked of the engine, not read off the
// error: on 2026-12-07 a Mac mini's Claude Code installer printed its completion line, was killed at
// Orbit's 10-minute limit, and the session failed with "isn't installed" while Claude ran.

func withShortInstallTimeout(t *testing.T) {
	t.Helper()
	saved := engineInstallTimeout
	engineInstallTimeout = 2 * time.Second
	t.Cleanup(func() { engineInstallTimeout = saved })
}

func withInstallConsent(t *testing.T) {
	t.Helper()
	configureEngineInstall(true, nil)
	t.Cleanup(func() { configureEngineInstall(false, nil) })
}

// writeEngine is the installer fragment that leaves a runnable engine at target.
func writeEngine(target string) string {
	return "printf '#!/bin/sh\\nexit 0\\n' > " + target + " && chmod +x " + target
}

// (1) The installer does its work, says so, and never exits: the session goes on.
func TestEnsureEngineContinuesWhenTheInstallerHangsAfterInstalling(t *testing.T) {
	withShortInstallTimeout(t)
	withInstallConsent(t)
	dir := t.TempDir()
	target := filepath.Join(dir, "orbit-fake-engine")
	bin := withFakeEngine(t, dir, writeEngine(target)+" && echo 'Next: run it' && sleep 60")

	var notes []string
	var msg string
	logs := captureLogs(t, func() {
		msg = ensureEngine(context.Background(), bin, func(n string) { notes = append(notes, n) })
	})
	if msg != "" {
		t.Fatalf("the engine runs, so the session must continue; got %q", msg)
	}
	if len(notes) == 0 || !strings.Contains(notes[len(notes)-1], "installed. Continuing") {
		t.Fatalf("the session should be told it continues, got %v", notes)
	}
	if !strings.Contains(logs, "install failed or timed out, but the engine runs at "+target) {
		t.Fatalf("the engine check's result must be logged, got:\n%s", logs)
	}
	// The process tree at the limit names what the shell was waiting for.
	if !strings.Contains(logs, "running at the limit: [") || !strings.Contains(logs, "sleep 60") {
		t.Fatalf("the installer's processes at the timeout must be logged, got:\n%s", logs)
	}
	// The teardown kills the whole group; a killed child awaiting its reaper is not a survivor.
	if !strings.Contains(logs, "still running after the teardown: none") {
		t.Fatalf("what survived the teardown must be logged, and nothing should have, got:\n%s", logs)
	}
}

func TestInstallEngineNowIsDoneWhenTheInstallerHangsAfterInstalling(t *testing.T) {
	withShortInstallTimeout(t)
	dir := t.TempDir()
	target := filepath.Join(dir, "orbit-fake-engine")
	bin := withFakeEngine(t, dir, writeEngine(target)+" && sleep 60")
	spec, _ := specFor(bin)

	if res := installEngineNow(spec); res.Status != installDone {
		t.Fatalf("the engine runs, so the install is done; got %+v", res)
	}
}

// (2) Nothing installed and the installer never exits: "timed out", with its last line.
func TestEnsureEngineSaysAnInstallTimedOut(t *testing.T) {
	withShortInstallTimeout(t)
	withInstallConsent(t)
	bin := withFakeEngine(t, t.TempDir(), "echo 'Downloading…' && sleep 60")

	msg := ensureEngine(context.Background(), bin, func(string) {})
	for _, want := range []string{
		"Fake Engine isn't installed on this runner",
		"Installing Fake Engine timed out after 2s",
		"The installer's last line: Downloading…",
		"orbit doctor",
	} {
		if !strings.Contains(msg, want) {
			t.Fatalf("want %q in %q", want, msg)
		}
	}
}

func TestInstallEngineNowSaysAnInstallTimedOut(t *testing.T) {
	withShortInstallTimeout(t)
	bin := withFakeEngine(t, t.TempDir(), "sleep 60")
	spec, _ := specFor(bin)

	res := installEngineNow(spec)
	if res.Status != installFailed || !strings.Contains(res.Message, "Installing Fake Engine timed out after") ||
		!strings.Contains(res.Message, "\nTry instead: ") {
		t.Fatalf("want a timed-out failure keeping its Try instead line, got %+v", res)
	}
}

// (3) The installer exits with an error and leaves no binary: "failed", with its last line.
func TestEnsureEngineSaysAnInstallFailed(t *testing.T) {
	withInstallConsent(t)
	bin := withFakeEngine(t, t.TempDir(), "echo 'curl: (6) Could not resolve host' >&2; exit 3")

	msg := ensureEngine(context.Background(), bin, func(string) {})
	for _, want := range []string{
		"Fake Engine isn't installed on this runner and installing it failed (exit status 3)",
		"The installer's last line: curl: (6) Could not resolve host",
	} {
		if !strings.Contains(msg, want) {
			t.Fatalf("want %q in %q", want, msg)
		}
	}
	if strings.Contains(msg, "timed out") {
		t.Fatalf("an installer that exited is not a timeout: %q", msg)
	}
}

// (4) A binary is there and does not answer, after an installer that failed or timed out: never
// "isn't installed".
func TestAnEngineThatIsThereButDoesNotAnswerIsNeverCalledNotInstalled(t *testing.T) {
	for _, tc := range []struct{ name, installer, what string }{
		{"failed", "echo 'checksum mismatch'; exit 1", "its installer failed (exit status 1)"},
		{"timed out", "echo 'checksum mismatch'; sleep 60", "its installer timed out after 2s"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			withShortInstallTimeout(t)
			withInstallConsent(t)
			dir := t.TempDir()
			dead := filepath.Join(dir, "orbit-fake-engine")
			if err := os.WriteFile(dead, []byte("#!/bin/sh\nkill -9 $$\n"), 0o755); err != nil {
				t.Fatal(err)
			}
			bin := withFakeEngine(t, dir, tc.installer)

			msg := ensureEngine(context.Background(), bin, func(string) {})
			want := "Fake Engine is installed on this runner (" + dead + ") but did not answer; " + tc.what
			if !strings.Contains(msg, want) || !strings.Contains(msg, "The installer's last line: checksum mismatch") {
				t.Fatalf("want %q and the last line in %q", want, msg)
			}
			if strings.Contains(msg, "isn't installed") {
				t.Fatalf("a binary that is present must not be reported as not installed: %q", msg)
			}

			spec, _ := specFor(bin)
			res := installEngineNow(spec)
			if res.Status != installFailed || !strings.Contains(res.Message, "but did not answer") ||
				strings.Contains(res.Message, "isn't installed") {
				t.Fatalf("Install button: want a did-not-answer failure, got %+v", res)
			}
		})
	}
}
