package main

import (
	"os"
	"path/filepath"
	"runtime"
	"testing"
)

// checkPrivateMode fails t unless path is as private as perm says: the mode on Unix, the owner-only access list on
// Windows, where the mode bits say nothing about who may open it.
func checkPrivateMode(t *testing.T, path string, perm os.FileMode) {
	t.Helper()
	info, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	if modeBitsMeanAccess {
		if got := info.Mode().Perm(); got != perm {
			t.Fatalf("%s has mode %04o, want %04o", path, got, perm)
		}
		return
	}
	if err := privateACLProblem(path); err != nil {
		t.Fatalf("%s is not private: %v", path, err)
	}
}

// setTestUserHome makes home the user's home directory for the test: HOME on Unix, USERPROFILE (which
// os.UserHomeDir reads) on Windows.
func setTestUserHome(t *testing.T, home string) {
	t.Helper()
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)
}

// ORBIT_HOME and config.json are made private by the trusted save path, and configStoragePrivate, which an agent's
// `orbit` call relies on before it uses the runner token, says so; a config another account may read is refused.
func TestSavedConfigIsPrivateAndCheckedAsPrivate(t *testing.T) {
	home := filepath.Join(t.TempDir(), "orbit-home")
	t.Setenv("ORBIT_HOME", home)
	if err := saveConfig(&RunnerConfig{ServerURL: "https://orbit.test", RunnerID: "r1", RunnerToken: "tok"}); err != nil {
		t.Fatal(err)
	}
	checkPrivateMode(t, home, machineHomePerm)
	checkPrivateMode(t, configPath(), configFilePerm)
	if err := configStoragePrivate(); err != nil {
		t.Fatalf("a freshly saved config is refused as not private: %v", err)
	}
	if _, err := privateProbeDir("probe"); err != nil {
		t.Fatalf("no probe directory in a private home: %v", err)
	}
	loosenForEveryone(t, configPath())
	if err := configStoragePrivate(); err == nil {
		t.Fatal("a config every account may read was accepted as private")
	}
	if err := hardenConfigStorage(); err != nil {
		t.Fatal(err)
	}
	if err := configStoragePrivate(); err != nil {
		t.Fatalf("hardening did not make the config private again: %v", err)
	}
}

// notADirectoryText is what this system says of a path that goes through a file: ENOTDIR on Unix, "not found" on
// Windows.
var notADirectoryText = map[bool]string{true: "not a directory", false: "cannot find the path"}[runtime.GOOS != "windows"]

// loosen opens path to other accounts as mode would on Unix: the mode there, an Everyone entry on Windows.
func loosen(t *testing.T, path string, mode os.FileMode) {
	t.Helper()
	if !modeBitsMeanAccess {
		loosenForEveryone(t, path)
		return
	}
	if err := os.Chmod(path, mode); err != nil {
		t.Fatal(err)
	}
}

// mustGitPath is a path git prints, in the spelling the runner keeps it in (gitPathOut).
func mustGitPath(t *testing.T, dir string, args ...string) string {
	t.Helper()
	p, _ := gitPathOut(mustGit(t, dir, args...), nil)
	return p
}
