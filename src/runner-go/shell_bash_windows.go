package main

import (
	"os"
	"path/filepath"
)

// agentBash is the bash the runner hands a command line to with `bash -lc`: a background job, a shell turn, a
// condition probe, a landing check. On Windows that is Git for Windows' bash, found from its install
// (gitForWindowsDir), not from PATH: Git's installer often puts only cmd\git.exe there, and a bare "bash" can
// name System32's WSL launcher, which runs the command in a Linux distribution rather than on this machine.
// Its bin\bash.exe sets up Git's environment before it runs the command, as the Git Bash a person opens does.
// "bash" from PATH is the fallback when Git for Windows is not installed, which `orbit doctor` reports.
func agentBash() string {
	if git := gitForWindowsDir(userHome()); git != "" {
		bash := filepath.Join(git, "bin", "bash.exe")
		if fi, err := os.Stat(bash); err == nil && !fi.IsDir() {
			return bash
		}
	}
	return "bash"
}
