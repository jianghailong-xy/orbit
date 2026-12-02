package main

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
)

// An engine npm installed on Windows is on PATH as a .cmd shim (codex.cmd, opencode.cmd, claude.cmd), and a batch
// file cannot carry what the runner passes an engine: cmd.exe re-reads its command line, so a multi-line argument
// (Claude Code's --append-system-prompt) is cut at the first line break, and %, ^, & and quotes in an argument are
// interpreted rather than passed. So the runner never starts an engine through its shim: it runs what the shim runs,
// node and the package's script, or the package's own .exe.

// engineCommand is exec.Command for an engine CLI, started without its npm shim on Windows (engineShimTarget).
func engineCommand(name string, args ...string) *exec.Cmd {
	return withoutEngineShim(exec.Command(name, args...))
}

// engineCommandContext is exec.CommandContext for an engine CLI, started without its npm shim on Windows.
func engineCommandContext(ctx context.Context, name string, args ...string) *exec.Cmd {
	return withoutEngineShim(exec.CommandContext(ctx, name, args...))
}

// withoutEngineShim points cmd at what the npm shim it would run runs, keeping its arguments. Anything else, and a
// shim this cannot read, is left as it is.
func withoutEngineShim(cmd *exec.Cmd) *exec.Cmd {
	if runtime.GOOS != "windows" || cmd.Err != nil {
		return cmd
	}
	argv, ok := engineShimTarget(cmd.Path)
	if !ok {
		return cmd
	}
	cmd.Path = argv[0]
	cmd.Args = append(argv, cmd.Args[1:]...)
	return cmd
}

// npmShimQuoted is a double-quoted word in an npm .cmd shim.
var npmShimQuoted = regexp.MustCompile(`"([^"]*)"`)

// engineShimTarget reads the npm .cmd shim at path and returns the program it runs with the arguments it puts
// before the caller's: the package's .exe alone, or node and the package's script. False for a file that is not a
// .cmd or .bat, is not a shim npm wrote, or names a target that is not there.
//
// npm's cmd-shim ends in the line that runs the package, `... "%_prog%"  "%dp0%\node_modules\<pkg>\<bin>" %*`, where
// %_prog% is the node.exe beside the shim or else node on PATH; an older cmd-shim wrote `"%~dp0\node.exe"` and
// `node` in the same places. A target that is an .exe is run directly. A shim that puts anything else between the
// program, the target and %* (an option from the script's #! line) is not read: it is left to run as it is.
func engineShimTarget(path string) ([]string, bool) {
	ext := strings.ToLower(filepath.Ext(path))
	if ext != ".cmd" && ext != ".bat" {
		return nil, false
	}
	if argv, ok := cursorLauncherTarget(path); ok {
		return argv, true
	}
	data, err := os.ReadFile(path)
	if err != nil || len(data) > 64<<10 {
		return nil, false
	}
	dir := filepath.Dir(path)
	var line string
	for _, l := range strings.Split(strings.ReplaceAll(string(data), "\r\n", "\n"), "\n") {
		if strings.Contains(l, "%*") {
			line = l
		}
	}
	end := strings.LastIndex(line, "%*")
	if end < 0 {
		return nil, false
	}
	quoted := npmShimQuoted.FindAllStringSubmatchIndex(line[:end], -1)
	if len(quoted) == 0 {
		return nil, false
	}
	last := quoted[len(quoted)-1]
	target := line[last[2]:last[3]]
	if !strings.Contains(target, "%dp0%") && !strings.Contains(target, "%~dp0") {
		return nil, false
	}
	if strings.TrimSpace(line[last[1]:end]) != "" {
		return nil, false
	}
	// What runs it: the word just before it, which must be node or the shim's own node.exe for a script.
	before := strings.TrimSpace(line[:last[0]])
	target = filepath.Clean(expandShimDir(target, dir))
	if _, err := os.Stat(target); err != nil {
		return nil, false
	}
	if strings.EqualFold(filepath.Ext(target), ".exe") {
		if !shimRunsDirectly(before) {
			return nil, false
		}
		return []string{target}, true
	}
	if !shimRunsNode(before) {
		return nil, false
	}
	node := filepath.Join(dir, "node.exe")
	if _, err := os.Stat(node); err != nil {
		if node, err = exec.LookPath("node"); err != nil {
			return nil, false
		}
	}
	return []string{node, target}, true
}

// expandShimDir replaces the shim's own directory in a word of it: %dp0% (which keeps its trailing \) and %~dp0.
func expandShimDir(word, dir string) string {
	return strings.NewReplacer("%dp0%", dir+`\`, "%~dp0", dir+`\`).Replace(word)
}

// shimRunsNode reports whether the text before a shim's target ends in the program that runs a script: "%_prog%",
// node, or the shim's own node.exe.
func shimRunsNode(before string) bool {
	lower := strings.ToLower(before)
	for _, prog := range []string{`"%_prog%"`, " node", `\node.exe"`} {
		if strings.HasSuffix(lower, prog) {
			return true
		}
	}
	return lower == "node"
}

// shimRunsDirectly reports whether the text before a shim's target is no program at all: the target is the first
// word of its line, as cmd-shim writes it for a package binary with no #! line.
func shimRunsDirectly(before string) bool {
	return before == ""
}

// cursorLauncherTarget reads Cursor CLI's Windows launcher, cursor-agent.cmd, which runs cursor-agent.ps1 in
// PowerShell, which runs the node.exe beside it on the index.js beside it: those two, when both are there.
func cursorLauncherTarget(path string) ([]string, bool) {
	if !strings.EqualFold(filepath.Base(path), cursorEntryPoint+".cmd") {
		return nil, false
	}
	dir := filepath.Dir(path)
	node, script := filepath.Join(dir, "node.exe"), filepath.Join(dir, "index.js")
	for _, f := range []string{node, script} {
		if info, err := os.Stat(f); err != nil || !info.Mode().IsRegular() {
			return nil, false
		}
	}
	return []string{node, script}, true
}

// windowsProcessEnv is what any Windows program needs from the runner's environment to start and reach the
// network, for an engine process whose environment is otherwise built from nothing: node cannot load its sockets
// without SystemRoot. None of these is a credential. Empty off Windows.
func windowsProcessEnv() []string {
	if runtime.GOOS != "windows" {
		return nil
	}
	var env []string
	for _, key := range []string{"SystemRoot", "windir", "ComSpec", "PATHEXT", "TEMP", "TMP", "USERNAME",
		"PROCESSOR_ARCHITECTURE", "NUMBER_OF_PROCESSORS", "OS", "ProgramData", "ProgramFiles"} {
		if value, ok := os.LookupEnv(key); ok {
			env = append(env, key+"="+value)
		}
	}
	return env
}
