package main

import (
	"runtime"
	"strings"
)

// Auto's command guard (codexAutoCommandNeedsApproval) reads a POSIX shell line. On Windows an engine's command runs
// in PowerShell (`powershell.exe -Command …`, or the command alone) or cmd.exe, where a different set of words
// downloads, deletes, reads secrets or runs code, and the backslash is a path separator rather than an escape. This
// is the part of the guard that reads those lines. It is a list of what to ask about, not a PowerShell parser, so
// whatever it cannot read — an encoded or file-based command, an escape character, code built at run time — asks.

// windowsShellKind is which Windows shell a command line runs in.
type windowsShellKind int

const (
	windowsShellNone windowsShellKind = iota
	windowsShellPowerShell
	windowsShellCmd
)

// codexWindowsShellCommand reads a command line that starts a Windows shell: the shell, the command it is given,
// and whether that could be read. A shell started any other way than with a command to run (-File, -EncodedCommand,
// an option this does not know, cmd /k) is not readable.
func codexWindowsShellCommand(command string) (windowsShellKind, string, bool) {
	trimmed := strings.TrimSpace(command)
	program, rest := windowsFirstWord(trimmed)
	switch windowsProgramName(program) {
	case "powershell", "pwsh":
		body, ok := powershellCommandArgument(rest)
		return windowsShellPowerShell, body, ok
	case "cmd":
		body, ok := cmdCommandArgument(rest)
		return windowsShellCmd, body, ok
	}
	return windowsShellNone, "", false
}

// windowsFirstWord splits off the first word of a line: a quoted program path whole, else up to the first space.
func windowsFirstWord(line string) (string, string) {
	if line == "" {
		return "", ""
	}
	if q := line[0]; q == '"' || q == '\'' {
		if end := strings.IndexByte(line[1:], q); end >= 0 {
			return line[1 : end+1], line[end+2:]
		}
		return line, ""
	}
	if end := strings.IndexAny(line, " \t"); end >= 0 {
		return line[:end], line[end:]
	}
	return line, ""
}

// windowsProgramName is a program word's name: its last path element in lower case, without .exe.
func windowsProgramName(program string) string {
	name := program[strings.LastIndexAny(program, `/\`)+1:]
	return strings.TrimSuffix(strings.ToLower(name), ".exe")
}

// powershellCommandArgument reads PowerShell's command line options up to -Command and returns what follows it.
// PowerShell takes any unambiguous start of an option's name (-NoP, -noni, -c), so options are matched that way.
func powershellCommandArgument(rest string) (string, bool) {
	for {
		rest = strings.TrimLeft(rest, " \t")
		word, after := windowsFirstWord(rest)
		if word == "" {
			return "", false
		}
		lower := strings.ToLower(word)
		if !strings.HasPrefix(lower, "-") && !strings.HasPrefix(lower, "/") {
			// PowerShell runs a first word that is no option as -Command, unless it names a script file.
			return powershellUnquoteCommand(rest)
		}
		option := lower[1:]
		switch {
		case option == "":
			return "", false
		case strings.HasPrefix("noprofile", option) && len(option) >= 3,
			strings.HasPrefix("nologo", option) && len(option) >= 3,
			strings.HasPrefix("noninteractive", option) && len(option) >= 4:
			rest = after
		case strings.HasPrefix("executionpolicy", option) && len(option) >= 2,
			strings.HasPrefix("windowstyle", option) && len(option) >= 1,
			strings.HasPrefix("outputformat", option) && len(option) >= 1:
			_, value := windowsFirstWord(strings.TrimLeft(after, " \t"))
			rest = value
		case strings.HasPrefix("command", option):
			return powershellUnquoteCommand(strings.TrimLeft(after, " \t"))
		default:
			// -EncodedCommand, -File, -ConfigurationName and the rest: nothing this can read.
			return "", false
		}
	}
}

// powershellUnquoteCommand is the text of a -Command argument: one quoted word unquoted, or the rest of the line.
func powershellUnquoteCommand(body string) (string, bool) {
	body = strings.TrimSpace(body)
	if body == "" {
		return "", false
	}
	if len(body) >= 2 && body[0] == '\'' && body[len(body)-1] == '\'' {
		inner := body[1 : len(body)-1]
		if strings.Contains(strings.ReplaceAll(inner, "''", ""), "'") {
			return "", false
		}
		return strings.ReplaceAll(inner, "''", "'"), true
	}
	if len(body) >= 2 && body[0] == '"' && body[len(body)-1] == '"' {
		inner := body[1 : len(body)-1]
		if strings.Contains(inner, `"`) {
			return "", false
		}
		return inner, true
	}
	return body, true
}

// cmdCommandArgument reads cmd.exe's switches up to /c and returns the command after it. cmd /k (which keeps a shell
// open) and switches this does not know are not readable.
func cmdCommandArgument(rest string) (string, bool) {
	for {
		rest = strings.TrimLeft(rest, " \t")
		word, after := windowsFirstWord(rest)
		switch strings.ToLower(word) {
		case "/d", "/q", "/s", "/a", "/u", "/e:on", "/e:off", "/v:off":
			rest = after
		case "/c":
			body := strings.TrimSpace(after)
			if len(body) >= 2 && body[0] == '"' && body[len(body)-1] == '"' {
				body = body[1 : len(body)-1]
			}
			return body, body != ""
		default:
			return "", false
		}
	}
}

// codexAutoWindowsCommandNeedsApproval reports whether a command must go to a person because of what it does in a
// Windows shell, or because it starts one in a way this cannot read. A line in no Windows shell counts as one for
// PowerShell on a Windows runner, which is where an engine's command runs there.
func codexAutoWindowsCommandNeedsApproval(command string) bool {
	kind, body, readable := codexWindowsShellCommand(command)
	if kind == windowsShellNone {
		if !codexCommandInPowerShellHere(command) {
			return false
		}
		kind, body, readable = windowsShellPowerShell, command, true
	}
	if !readable {
		return true
	}
	// A shell started inside the command is read no further: whatever it is given is out of sight.
	if nested, _, _ := codexWindowsShellCommand(body); nested != windowsShellNone || windowsCommandNamesAShell(body) {
		return true
	}
	if codexAutoCommandNeedsApproval(body, nil) {
		return true
	}
	if kind == windowsShellCmd {
		return cmdCommandNeedsApproval(body)
	}
	return powershellCommandNeedsApproval(body)
}

// codexCommandInPowerShellHere reports whether a command that names no Windows shell runs in PowerShell anyway:
// on a Windows runner, unless it is handed to bash (`bash -lc '…'`, Git for Windows' bash), which the POSIX guard
// reads.
func codexCommandInPowerShellHere(command string) bool {
	if runtime.GOOS != "windows" {
		return false
	}
	_, wrapped := codexShellWrapperBody(command)
	return !wrapped
}

// windowsCommandNamesAShell reports whether a shell is started anywhere in a command, not only at its start.
func windowsCommandNamesAShell(body string) bool {
	lower := strings.ToLower(body)
	for _, shell := range []string{"powershell", "pwsh", "cmd", "wsl", "bash", "wscript", "cscript", "mshta"} {
		if codexShellWord(lower, shell) {
			return true
		}
	}
	return false
}

// powershellAskWords are PowerShell commands, aliases and words that act on another system, delete recursively,
// read secrets, change the machine, or run code a person cannot see in the line. Matched as whole words in lower
// case, wherever they are: a word that is only ever an argument costs a card, never an unseen action.
var powershellAskWords = []string{
	// Network.
	"invoke-webrequest", "iwr", "invoke-restmethod", "irm", "wget", "start-bitstransfer", "net.webclient",
	"system.net.http", "downloadstring", "downloadfile", "send-mailmessage", "sftp",
	// Code a person cannot read in the line.
	"invoke-expression", "iex", "invoke-command", "icm", "start-process", "saps", "start-job", "sajb",
	"invoke-item", "ii", "add-type", "new-pssession", "enter-pssession", "set-alias", "new-alias", "scriptblock",
	"frombase64string", "encodedcommand", "start-threadjob", "invoke-wmimethod", "invoke-cimmethod",
	// Secrets and the environment as a whole.
	"get-credential", "convertfrom-securestring", "cmdkey", "export-pfxcertificate", "getenvironmentvariables",
	// The machine, its accounts, services, registry and security.
	"set-executionpolicy", "icacls", "takeown", "set-acl", "reg", "regedit", "set-itemproperty", "new-itemproperty",
	"remove-itemproperty", "schtasks", "register-scheduledtask", "unregister-scheduledtask", "new-service",
	"set-service", "stop-service", "start-service", "restart-service", "stop-computer", "restart-computer",
	"format-volume", "clear-disk", "diskpart", "bcdedit", "netsh", "runas", "add-mppreference", "set-mppreference",
	"new-localuser", "add-localgroupmember", "symboliclink", "junction", "hardlink",
	// Package installs.
	"winget", "choco", "scoop", "install-module", "install-package", "install-script",
}

// powershellRecursiveDeletes are PowerShell's ways to delete, asked about when they recurse.
var powershellRecursiveDeletes = []string{"remove-item", "ri", "rm", "del", "erase", "rd", "rmdir"}

// powershellCommandNeedsApproval reports whether a PowerShell command has to be asked about.
func powershellCommandNeedsApproval(body string) bool {
	lower := strings.ToLower(body)
	// PowerShell's escape character can spell any word in pieces (Re`move-Item), and the call and dot-source
	// operators run what a string or a variable holds.
	if strings.ContainsAny(body, "`") || powershellCallsComputedCommand(lower) {
		return true
	}
	for _, word := range powershellAskWords {
		if codexShellWord(lower, word) {
			return true
		}
	}
	// The registry and the environment as drives (HKLM:\, Env:), and every variable at once.
	for _, drive := range []string{"hklm:", "hkcu:", "registry::", "cert:", "[environment]::"} {
		if strings.Contains(lower, drive) {
			return true
		}
	}
	if powershellNamesEnvDrive(lower) {
		return true
	}
	// Secret files in Windows' spelling (the POSIX list has .ssh/ and .aws/).
	for _, path := range []string{`.ssh\`, `.aws\`, `\credentials`, `.git-credentials`} {
		if strings.Contains(lower, path) {
			return true
		}
	}
	return powershellDeletesRecursively(lower)
}

// powershellCallsComputedCommand reports a call (&) or dot-source (.) of anything but a plain quoted path or
// name: `& $x`, `& ("a"+"b")`, `. { … }`.
func powershellCallsComputedCommand(lower string) bool {
	for i := 0; i < len(lower); i++ {
		c := lower[i]
		if c != '&' && c != '.' {
			continue
		}
		// `&&` is a pipeline chain in PowerShell 7, and a dot inside a word (file.txt, ..\x) is no operator.
		if c == '&' && (i+1 < len(lower) && lower[i+1] == '&' || i > 0 && lower[i-1] == '&') {
			continue
		}
		if c == '.' && i > 0 && !strings.ContainsRune(" \t;|&({", rune(lower[i-1])) {
			continue
		}
		next := strings.TrimLeft(lower[i+1:], " \t")
		if c == '.' && (next == lower[i+1:] || next == "") {
			continue // `.\x.ps1` or `..`: a path, not the dot-source operator followed by a space
		}
		if next != "" && strings.ContainsRune("$({[", rune(next[0])) {
			return true
		}
		if c == '.' && next != "" {
			return true // dot-sourcing a script runs it in this scope
		}
	}
	return false
}

// powershellNamesEnvDrive reports the Env: drive (Get-ChildItem Env:, ls env:\), which lists every variable — what
// printenv is in a POSIX shell. One variable read as $env:NAME is not this.
func powershellNamesEnvDrive(lower string) bool {
	for start := 0; ; {
		at := strings.Index(lower[start:], "env:")
		if at < 0 {
			return false
		}
		at += start
		if at == 0 || lower[at-1] != '$' && !codexShellWordChar(lower[at-1]) {
			return true
		}
		start = at + len("env:")
	}
}

// powershellDeletesRecursively reports a delete (Remove-Item or an alias of it) given -Recurse, or any start of it.
func powershellDeletesRecursively(lower string) bool {
	for _, segment := range strings.FieldsFunc(lower, func(r rune) bool { return strings.ContainsRune(";|&\n(){}", r) }) {
		words := strings.Fields(segment)
		if len(words) == 0 {
			continue
		}
		deletes := false
		for _, cmd := range powershellRecursiveDeletes {
			if windowsProgramName(words[0]) == cmd {
				deletes = true
			}
		}
		if !deletes {
			continue
		}
		for _, w := range words[1:] {
			if strings.HasPrefix(w, "-r") || w == "/s" {
				return true
			}
		}
	}
	return false
}

// cmdAskWords are cmd.exe commands asked about, beside PowerShell's list: set (every variable, as printenv), and the
// recursive deletes and machine changes cmd spells its own way.
var cmdAskWords = []string{"set", "reg", "icacls", "takeown", "schtasks", "sc", "net", "netsh", "format", "diskpart",
	"bcdedit", "runas", "cmdkey", "mklink", "start", "call", "certutil", "bitsadmin", "winget", "choco"}

// cmdCommandNeedsApproval reports whether a cmd.exe command has to be asked about.
func cmdCommandNeedsApproval(body string) bool {
	lower := strings.ToLower(body)
	// ^ escapes anything in cmd, and %…% and !…! expand variables, so the line run is not the line read.
	if strings.ContainsAny(body, "^%!") {
		return true
	}
	for _, word := range cmdAskWords {
		if codexShellWord(lower, word) {
			return true
		}
	}
	if powershellCommandNeedsApproval(body) {
		return true
	}
	for _, segment := range strings.FieldsFunc(lower, func(r rune) bool { return strings.ContainsRune("&|\n()", r) }) {
		words := strings.Fields(segment)
		if len(words) > 0 && (words[0] == "rd" || words[0] == "rmdir" || words[0] == "del" || words[0] == "erase") {
			for _, w := range words[1:] {
				if w == "/s" {
					return true
				}
			}
		}
	}
	return false
}
