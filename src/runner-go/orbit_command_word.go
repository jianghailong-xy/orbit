package main

import (
	"path/filepath"
	"runtime"
)

// orbitCLICommandWord is the Orbit CLI at exe as the word an agent types to run it from its shell: on Unix the
// path, single-quoted. On Windows an agent's shell is PowerShell or Git Bash, and PowerShell reads a quoted path
// as a string, not as a command to run; the path with forward slashes and no quotes runs in both
// (windowsCommandWord). Only a path with no such form is quoted, which Git Bash still runs.
func orbitCLICommandWord(exe string) string {
	if runtime.GOOS != "windows" {
		return shellQuote(exe)
	}
	if word := windowsCommandWord(exe); word != "" {
		return word
	}
	return shellQuote(filepath.ToSlash(exe))
}

// windowsCommandWord is the Windows path exe as one word PowerShell and bash both run as it stands: with forward
// slashes, which both take, and nothing either reads specially. A path with a space or another such character
// (a user name with one in it) is tried in its short 8.3 form, which has none. "" when neither form is one.
func windowsCommandWord(exe string) string {
	for _, path := range []string{exe, windowsShortPath(exe)} {
		if word := filepath.ToSlash(path); windowsWordSafe(word) {
			return word
		}
	}
	return ""
}

// windowsWordSafe: an absolute path on a drive (C:/...), the rest only what shellWordSafe allows, and the "~" of
// an 8.3 name, which neither shell expands inside a word.
func windowsWordSafe(word string) bool {
	if len(word) < 4 || word[1] != ':' || word[2] != '/' || !(word[0] >= 'A' && word[0] <= 'Z' || word[0] >= 'a' && word[0] <= 'z') {
		return false
	}
	for _, r := range word[3:] {
		if r != '~' && !shellWordSafe(string(r)) {
			return false
		}
	}
	return true
}

// orbitHookCommandWord is the Orbit CLI at exe at the head of a hook command an engine runs through its shell: as
// it always was on Unix, and on Windows the word both its shells run (orbitCLICommandWord), since Git Bash, which
// Claude Code runs hooks with there, drops the backslashes of a bare Windows path.
func orbitHookCommandWord(exe string) string {
	if runtime.GOOS != "windows" {
		return exe
	}
	return orbitCLICommandWord(exe)
}

// orbitCLIArgvExecutable is the Orbit CLI at exe as argv[0] of the commands the capabilities document and the guide
// offer: as it is on Unix, and on Windows with forward slashes, the word an agent is told to type
// (windowsCommandWord). Windows starts a program by such a path as by the other, and an agent that joins the argv
// into a command line then runs the command its instructions name and its permission rules pre-approve, where a
// bare backslashed path loses its backslashes in Git Bash.
func orbitCLIArgvExecutable(exe string) string {
	if runtime.GOOS != "windows" || exe == "" {
		return exe
	}
	if word := windowsCommandWord(exe); word != "" {
		return word
	}
	return filepath.ToSlash(exe)
}
