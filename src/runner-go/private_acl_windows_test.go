//go:build windows

package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"golang.org/x/sys/windows"
)

// loosenForEveryone grants Everyone read access to path, as an inherited or hand-made ACL might.
func loosenForEveryone(t *testing.T, path string) {
	t.Helper()
	if out, err := exec.Command("icacls", path, "/grant", "*S-1-1-0:(R)").CombinedOutput(); err != nil {
		t.Fatalf("icacls: %v %s", err, out)
	}
}

// The owner-only DACL allows this account, SYSTEM and Administrators, is protected from the parent's, and is what a
// directory's children inherit.
func TestRestrictToOwnerLeavesOnlyThisAccountSystemAndAdministrators(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "private")
	if err := os.Mkdir(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	loosenForEveryone(t, dir)
	if err := privateACLProblem(dir); err == nil || !strings.Contains(err.Error(), "Everyone") {
		t.Fatalf("a directory Everyone may read reads as private: %v", err)
	}
	if err := protectPrivateRoot(dir); err != nil {
		t.Fatal(err)
	}
	if protected, err := privateACLProtected(dir); err != nil || !protected {
		t.Fatalf("protected = %v, %v", protected, err)
	}
	child := filepath.Join(dir, "child.json")
	if err := os.WriteFile(child, []byte("{}"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := privateACLProblem(child); err != nil {
		t.Fatalf("a file made in the private directory did not inherit its access list: %v", err)
	}
	out, err := exec.Command("icacls", dir).CombinedOutput()
	if err != nil {
		t.Fatalf("icacls: %v %s", err, out)
	}
	sids, _ := privateACLSIDs()
	self := sidName(sids[0])
	for _, line := range strings.Split(strings.TrimSpace(string(out)), "\n") {
		line = strings.TrimSpace(strings.TrimPrefix(line, dir))
		if line == "" || strings.HasPrefix(line, "Successfully processed") {
			continue
		}
		if !strings.HasPrefix(line, self+":") && !strings.HasPrefix(line, `NT AUTHORITY\SYSTEM:`) && !strings.HasPrefix(line, `BUILTIN\Administrators:`) {
			t.Errorf("icacls shows an entry for someone else: %q", line)
		}
	}
}

// A symbolic link this account may not make is a junction for a directory and a hard link for a file; removing
// either leaves what it pointed at.
func TestLinkPathFallsBackToAJunctionOrAHardLink(t *testing.T) {
	root := t.TempDir()
	dir := filepath.Join(root, "dir")
	if err := os.Mkdir(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "inside.txt"), []byte("in"), 0o644); err != nil {
		t.Fatal(err)
	}
	junction := filepath.Join(root, "junction")
	if err := createJunction(dir, junction); err != nil {
		t.Fatal(err)
	}
	if data, err := os.ReadFile(filepath.Join(junction, "inside.txt")); err != nil || string(data) != "in" {
		t.Fatalf("through the junction: %q, %v", data, err)
	}
	if err := os.Remove(junction); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(dir, "inside.txt")); err != nil {
		t.Fatalf("removing the junction removed its target's contents: %v", err)
	}
	if !symlinkRefused(&os.LinkError{Op: "symlink", Err: windows.ERROR_PRIVILEGE_NOT_HELD}) {
		t.Fatal("ERROR_PRIVILEGE_NOT_HELD is not read as a refused symlink")
	}
}

// The runner hands core.longpaths=true to every git it starts, after the pairs the environment already has.
func TestEnableGitLongPathsAddsAGitConfigPair(t *testing.T) {
	t.Setenv("GIT_CONFIG_COUNT", "1")
	t.Setenv("GIT_CONFIG_KEY_0", "user.name")
	t.Setenv("GIT_CONFIG_VALUE_0", "Someone")
	t.Setenv("GIT_CONFIG_KEY_1", "")
	t.Setenv("GIT_CONFIG_VALUE_1", "")
	enableGitLongPaths()
	enableGitLongPaths()
	if os.Getenv("GIT_CONFIG_COUNT") != "2" || os.Getenv("GIT_CONFIG_KEY_1") != "core.longpaths" || os.Getenv("GIT_CONFIG_VALUE_1") != "true" {
		t.Fatalf("GIT_CONFIG_COUNT=%s KEY_1=%s VALUE_1=%s", os.Getenv("GIT_CONFIG_COUNT"), os.Getenv("GIT_CONFIG_KEY_1"), os.Getenv("GIT_CONFIG_VALUE_1"))
	}
	out, err := exec.Command("git", "config", "--get", "core.longpaths").Output()
	if err != nil || strings.TrimSpace(string(out)) != "true" {
		t.Fatalf("git reads core.longpaths = %q, %v", out, err)
	}
}
