package main

import (
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

// The Orbit CLI's path as an agent is told to type it runs from both shells an agent has on Windows: PowerShell
// (Codex) and Git Bash (Claude Code), with a space in the path as a user name can put there.
func TestTheOrbitCommandWordRunsFromPowerShellAndGitBash(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "John Smith", ".orbit", "bin")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	exe := filepath.Join(dir, "orbit.exe")
	copyFileForTest(t, filepath.Join(os.Getenv("SystemRoot"), "System32", "whoami.exe"), exe)

	word := orbitCLICommandWord(exe)
	if strings.ContainsAny(word, `\ '`) {
		if windowsShortPath(exe) == "" {
			t.Skipf("this volume makes no 8.3 names, so %q has no form PowerShell runs unquoted", exe)
		}
		t.Fatalf("orbitCLICommandWord(%q) = %q, want forward slashes with no space or quote", exe, word)
	}
	if got := orbitCLIPermissionExecutable(exe); got != word {
		t.Errorf("the permission rules name %q, the instructions %q", got, word)
	}

	want, err := exec.Command(exe).Output()
	if err != nil {
		t.Fatal(err)
	}
	for name, cmd := range map[string]*exec.Cmd{
		"PowerShell": exec.Command("powershell.exe", "-NoLogo", "-NoProfile", "-NonInteractive", "-Command", word),
		"Git Bash":   exec.Command(agentBash(), "-lc", word),
	} {
		out, err := cmd.CombinedOutput()
		if err != nil || strings.TrimSpace(string(out)) != strings.TrimSpace(string(want)) {
			t.Errorf("%s ran %s: %v: %q, want %q", name, word, err, out, want)
		}
	}
}

// agentBash is Git for Windows' bash, never System32's WSL launcher, and runs a command in the directory it is
// given: its login profile does not move it to HOME.
func TestAgentBashIsGitForWindowsBashAndKeepsTheDirectory(t *testing.T) {
	bash := agentBash()
	if !filepath.IsAbs(bash) || !strings.EqualFold(filepath.Base(bash), "bash.exe") {
		t.Fatalf("agentBash() = %q, want Git for Windows' bin\\bash.exe", bash)
	}
	if git := gitForWindowsDir(userHome()); !strings.HasPrefix(strings.ToLower(bash), strings.ToLower(git)) {
		t.Errorf("agentBash() = %q, not in Git for Windows at %q", bash, git)
	}
	dir := t.TempDir()
	cmd := exec.Command(bash, "-lc", "pwd -W")
	cmd.Dir = dir
	out, err := cmd.Output()
	if err != nil {
		t.Fatal(err)
	}
	if got := filepath.Clean(strings.TrimSpace(string(out))); !strings.EqualFold(got, filepath.Clean(dir)) {
		t.Errorf("bash -lc ran in %q, want %q", got, dir)
	}
}

func copyFileForTest(t *testing.T, from, to string) {
	t.Helper()
	in, err := os.Open(from)
	if err != nil {
		t.Fatal(err)
	}
	defer in.Close()
	out, err := os.Create(to)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := io.Copy(out, in); err != nil {
		t.Fatal(err)
	}
	if err := out.Close(); err != nil {
		t.Fatal(err)
	}
}
