package main

// Trusting a checkout's own .agents/hooks.json (docs/antigravity-runtime-contract.md §3.7).
//
// guardAntigravityProjectConfig refuses to start agy on a checkout that brings hooks, because agy runs them before
// every tool call with no question asked. An owner who put the file there themselves can approve it once, on a card
// in the session: the approval is a record on the SERVER, for this account, this runner, the file's real path and
// its SHA-256, with the SHA-256 of every program its hooks name. The server sends the account's records with each
// claim (ClaimedSession.AgyHookTrust) and answers a card it already holds a record for. Nothing is kept on the
// runner: a command the session runs unasked in Auto could write it.
//
// What can be trusted is narrow on purpose, and anything else keeps the plain refusal:
//
//   - only hooks.json. mcp_config.json, plugins.json and plugins/ start servers and load code Orbit cannot list.
//   - only PreToolUse command hooks. Measured on agy 1.5.31 over ACP, a PreToolUse hook runs before agy's own
//     review and its "allow" never suppresses session/request_permission, while its "deny" blocks the call in every
//     mode: such a hook can only narrow what runs. No other hook event has been measured.
//   - only a file this code reads completely: valid UTF-8 JSON of the one shape above, within agyHooksTrustMaxBytes,
//     every hook's program and every file its command names found, so that it can be pinned (agyHookExecutables).
//
// The check is the whole file again every time: before each agy is started, before each prompt a running agy is
// sent, and after each tool call of a session whose hooks are trusted. A changed hooks.json or a changed program
// matches no record, so it is refused and asked about again.

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"sort"
	"strings"
	"unicode/utf8"
)

// agyHookTrustToolName is the tool name the trust card is filed under. The server matches on it, so both ends
// spell it alike (apiserver sessions/agy-hook-trust.ts).
const agyHookTrustToolName = "orbit_agy_hooks_trust"

// agyHooksTrustMaxBytes is the largest hooks.json the card can show whole. A larger one keeps the plain refusal.
const agyHooksTrustMaxBytes = 32 << 10

// AgyHookTrust is one approval: a hooks.json at its real path and SHA-256, and the programs its hooks run.
type AgyHookTrust struct {
	Path        string              `json:"path"`
	SHA256      string              `json:"sha256"`
	Executables []AgyHookExecutable `json:"executables,omitempty"`
}

// AgyHookExecutable is a program a trusted hook runs, pinned by the SHA-256 of its bytes.
type AgyHookExecutable struct {
	Path   string `json:"path"`
	SHA256 string `json:"sha256"`
}

// agyGuardTrust is what a guard that can trust hooks reads: the claim's records, and the PATH agy is started with,
// which is where a hook's bare program name is looked up.
type agyGuardTrust struct {
	records []AgyHookTrust
	pathEnv string
}

// agyHooksInspection is a hooks.json read for trust: its real path, its bytes and what they run.
type agyHooksInspection struct {
	Path        string
	Content     []byte
	SHA256      string
	Executables []AgyHookExecutable
}

// agyHooksTrustNeeded is the guard's refusal of a hooks.json the owner can be asked to trust. Its text is the plain
// refusal, which is what a caller that cannot ask (a headless SubAgent, a steer) reports.
type agyHooksTrustNeeded struct {
	error
	hooks agyHooksInspection
}

func (r agyHooksTrustNeeded) Unwrap() error { return r.error }

// inspectAgyHooks reads a hooks.json for trust, or reports that it cannot be trusted at all.
func inspectAgyHooks(path, pathEnv string) (agyHooksInspection, bool) {
	real, err := filepath.EvalSymlinks(path)
	if err != nil {
		return agyHooksInspection{}, false
	}
	if real, err = filepath.Abs(real); err != nil {
		return agyHooksInspection{}, false
	}
	info, err := os.Stat(real)
	if err != nil || !info.Mode().IsRegular() || info.Size() > agyHooksTrustMaxBytes {
		return agyHooksInspection{}, false
	}
	content, err := os.ReadFile(real)
	if err != nil || len(content) > agyHooksTrustMaxBytes || !utf8.Valid(content) || bytes.IndexByte(content, 0) >= 0 {
		return agyHooksInspection{}, false
	}
	commands, ok := agyTrustableHookCommands(content)
	if !ok {
		return agyHooksInspection{}, false
	}
	// Where agy runs the hooks: the .agents directory path was found in (§3.7).
	hookDir, err := filepath.EvalSymlinks(filepath.Dir(path))
	if err != nil {
		return agyHooksInspection{}, false
	}
	if hookDir, err = filepath.Abs(hookDir); err != nil {
		return agyHooksInspection{}, false
	}
	executables, ok := agyHookExecutables(commands, hookDir, pathEnv)
	if !ok {
		return agyHooksInspection{}, false
	}
	sum := sha256.Sum256(content)
	return agyHooksInspection{Path: real, Content: content, SHA256: hex.EncodeToString(sum[:]), Executables: executables}, true
}

// agyTrustableHookCommands is the command line of every hook in a hooks.json, when the file is nothing but
// PreToolUse command hooks: {"<name>": {"PreToolUse": [{"matcher": "", "hooks": [{"type": "command", "command":
// "…", "timeout": 10}]}]}}. A key this does not know is a setting whose effect nobody measured, so it is not
// trustable; nor is a file with no hook, which has nothing to approve. The server reads the same shape for the
// card (agy-hook-trust.ts).
func agyTrustableHookCommands(content []byte) ([]string, bool) {
	var file map[string]map[string]json.RawMessage
	if !agyStrictJSON(content, &file) {
		return nil, false
	}
	var commands []string
	for _, events := range file {
		for event, raw := range events {
			if event != "PreToolUse" {
				return nil, false
			}
			var entries []struct {
				Matcher *string `json:"matcher"`
				Hooks   []struct {
					Type    string   `json:"type"`
					Command string   `json:"command"`
					Timeout *float64 `json:"timeout"`
				} `json:"hooks"`
			}
			if !agyStrictJSON(raw, &entries) {
				return nil, false
			}
			for _, entry := range entries {
				for _, hook := range entry.Hooks {
					if hook.Type != "command" || strings.TrimSpace(hook.Command) == "" {
						return nil, false
					}
					commands = append(commands, hook.Command)
				}
			}
		}
	}
	return commands, len(commands) > 0
}

func agyStrictJSON(data []byte, into interface{}) bool {
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.DisallowUnknownFields()
	if dec.Decode(into) != nil {
		return false
	}
	_, err := dec.Token()
	return err == io.EOF
}

// agyHookExecutables pins what the hooks run: each command's program, and every other word of it that names a file
// (a script handed to an interpreter) or a program on pathEnv (`timeout 5 guard`, `sh -c guard`). agy runs a command
// with `sh -c` in hookDir, the .agents directory its hooks.json is in, so that is where a relative word is looked up,
// the program's own (`./guard.sh`) included. False when a program cannot be found or read, and when what runs cannot
// be told from the command (agyHookRelativeFile, agyHookHidesWhatItRuns): what is not pinned could change, or appear,
// after the approval.
func agyHookExecutables(commands []string, hookDir, pathEnv string) ([]AgyHookExecutable, bool) {
	pinned := map[string]string{}
	pin := func(path string) bool {
		if _, done := pinned[path]; done {
			return true
		}
		sum, ok := agyFileSHA256(path)
		if ok {
			pinned[path] = sum
		}
		return ok
	}
	for _, command := range commands {
		words := shellWords(command)
		// What the shell fills in as the hook runs is not in the file, and after a cd relative words are not read
		// from hookDir.
		if len(words) == 0 || strings.ContainsAny(command, "$`") || slices.Contains(words, "cd") || slices.Contains(words, "pushd") ||
			agyHookHidesWhatItRuns(words, hookDir) {
			return nil, false
		}
		program := words[0]
		if !filepath.IsAbs(program) {
			if strings.ContainsAny(program, `/\`) {
				program, _ = agyHookRelativeFile(hookDir, program)
			} else {
				program = agyLookPath(program, pathEnv)
			}
			if program == "" {
				return nil, false
			}
		}
		if !pin(filepath.Clean(program)) {
			return nil, false
		}
		for _, word := range words[1:] {
			// --script=guard.py names guard.py, unless the whole word is a path itself.
			if name, value, ok := strings.Cut(word, "="); ok && value != "" && !strings.ContainsAny(name, `/\`) {
				if _, err := os.Lstat(filepath.Join(hookDir, word)); err != nil {
					word = value
				}
			}
			if !filepath.IsAbs(word) {
				file, ok := agyHookRelativeFile(hookDir, word)
				if !ok || (file != "" && !pin(file)) {
					return nil, false
				}
				if !strings.ContainsAny(word, `/\`) {
					if named := agyLookPath(word, pathEnv); named != "" && !pin(named) {
						return nil, false
					}
				}
				continue
			}
			if info, err := os.Stat(word); err == nil && info.Mode().IsRegular() && !pin(filepath.Clean(word)) {
				return nil, false
			}
		}
	}
	out := make([]AgyHookExecutable, 0, len(pinned))
	for path, sum := range pinned {
		out = append(out, AgyHookExecutable{Path: path, SHA256: sum})
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Path < out[j].Path })
	return out, true
}

// agyHookIndirectPrograms run something their command line does not name where this would look for it: from another
// directory or PATH (env, sudo), from standard input (xargs), or from a file they find by themselves (make, npm).
var agyHookIndirectPrograms = map[string]bool{
	"env": true, "sudo": true, "doas": true, "su": true, "runuser": true, "chroot": true, "xargs": true, "parallel": true,
	"make": true, "gmake": true, "npm": true, "npx": true, "pnpm": true, "yarn": true, "bunx": true, "uv": true, "uvx": true, "pipx": true,
}

// agyHookInterpreter matches an interpreter that can also load a module by name or run code from its command line.
var agyHookInterpreter = regexp.MustCompile(`^(python|pythonw|pypy|node|nodejs|deno|bun|tsx|ts-node|ruby|perl|php|lua|luajit|osascript)[0-9.]*$`)

// agyHookPlainOption matches the options that may come between an interpreter and its script, none of which loads
// or runs anything: Python's -u, -B, -I and the like, and warnings on or off.
var agyHookPlainOption = regexp.MustCompile(`^(-[bBdIOqsSuvw]+|--no-warnings)$`)

// agyHookHidesWhatItRuns is whether a command uses a program of agyHookIndirectPrograms, or an interpreter that is
// not handed a script file first: `python3 -m guard` loads guard.py from the hook's directory, and `python3 -c`,
// `node --require` and `ruby -r` can too. The words are read wherever they stand, since any of them may be a program.
func agyHookHidesWhatItRuns(words []string, hookDir string) bool {
	for i, word := range words {
		name := strings.TrimSuffix(filepath.Base(word), ".exe")
		if agyHookIndirectPrograms[name] {
			return true
		}
		if !agyHookInterpreter.MatchString(name) {
			continue
		}
		rest := words[i+1:]
		for len(rest) > 0 && agyHookPlainOption.MatchString(rest[0]) {
			rest = rest[1:]
		}
		if len(rest) == 0 {
			return true
		}
		script := rest[0]
		if !filepath.IsAbs(script) {
			script, _ = agyHookRelativeFile(hookDir, script)
		}
		if info, err := os.Stat(script); err != nil || !info.Mode().IsRegular() {
			return true
		}
	}
	return false
}

// agyHookRelativeFile is the real path of the regular file a hook command's relative word names from hookDir, or ""
// for a word that names none, like the `deny` of `--mode deny`. False for a word that may name a file and cannot be
// pinned: one that names something else there (a directory, which an interpreter can run), one the shell expands
// (a glob, `~`), and one that looks like a path, with a separator or a file's extension, and leads nowhere yet.
func agyHookRelativeFile(hookDir, word string) (string, bool) {
	if strings.ContainsAny(word, "*?[~") {
		return "", false
	}
	// Not filepath.Join: it would drop `link/..` before the link is followed.
	path := hookDir + string(filepath.Separator) + word
	if real, err := filepath.EvalSymlinks(path); err == nil {
		info, err := os.Stat(real)
		return real, err == nil && info.Mode().IsRegular()
	}
	if _, err := os.Lstat(path); err == nil {
		return "", false // a link that leads nowhere
	}
	return "", !strings.ContainsAny(word, `/\`) && !agyFileExtension.MatchString(word)
}

// agyFileExtension matches a word that ends as a file name does: hook.py, guard.sh, but not 1.5 or a trailing dot.
var agyFileExtension = regexp.MustCompile(`\.[A-Za-z][A-Za-z0-9_]*$`)

// agyLookPath finds a bare program name on pathEnv, as the shell that runs the hook would. Only absolute
// directories are read: a relative PATH entry depends on the directory the hook runs in.
func agyLookPath(name, pathEnv string) string {
	for _, dir := range filepath.SplitList(pathEnv) {
		if !filepath.IsAbs(dir) {
			continue
		}
		candidate := filepath.Join(dir, name)
		if info, err := os.Stat(candidate); err == nil && info.Mode().IsRegular() && info.Mode().Perm()&0o111 != 0 {
			return candidate
		}
	}
	return ""
}

func agyFileSHA256(path string) (string, bool) {
	f, err := os.Open(path)
	if err != nil {
		return "", false
	}
	defer f.Close()
	if info, err := f.Stat(); err != nil || !info.Mode().IsRegular() {
		return "", false
	}
	h := sha256.New()
	if _, err := io.Copy(h, f); err != nil {
		return "", false
	}
	return hex.EncodeToString(h.Sum(nil)), true
}

// trustedBy is whether one of the owner's approvals covers this file exactly as it stands: the same real path,
// the same bytes, and the same programs with the same bytes.
func (i agyHooksInspection) trustedBy(records []AgyHookTrust) bool {
	for _, record := range records {
		if record.Path != i.Path || !strings.EqualFold(record.SHA256, i.SHA256) || len(record.Executables) != len(i.Executables) {
			continue
		}
		pinned := make(map[string]string, len(record.Executables))
		for _, exe := range record.Executables {
			pinned[exe.Path] = strings.ToLower(exe.SHA256)
		}
		same := true
		for _, exe := range i.Executables {
			same = same && pinned[exe.Path] == exe.SHA256
		}
		if same {
			return true
		}
	}
	return false
}

// key names this exact state of the file and its programs: one card is asked per key in a turn.
func (i agyHooksInspection) key() string {
	h := sha256.New()
	_, _ = io.WriteString(h, i.Path+"\n"+i.SHA256+"\n")
	for _, exe := range i.Executables {
		_, _ = io.WriteString(h, exe.Path+"\n"+exe.SHA256+"\n")
	}
	return hex.EncodeToString(h.Sum(nil))
}

// card is the body the trust card is filed with. The server reads the hooks out of content itself and computes
// its SHA-256, so what the owner reads is what the bytes they approve say (agy-hook-trust.ts).
func (i agyHooksInspection) card(turnID string) map[string]interface{} {
	return map[string]interface{}{
		"toolName":  agyHookTrustToolName,
		"toolUseId": agyHookTrustToolName + ":" + turnID + ":" + i.key()[:16],
		"input": map[string]interface{}{
			"path":        i.Path,
			"content":     string(i.Content),
			"executables": i.Executables,
		},
	}
}

// withAgyHookTrust adds an approval to a claim's records, in place of an earlier one for the same file.
func withAgyHookTrust(records []AgyHookTrust, added AgyHookTrust) []AgyHookTrust {
	out := make([]AgyHookTrust, 0, len(records)+1)
	for _, record := range records {
		if record.Path != added.Path {
			out = append(out, record)
		}
	}
	return append(out, added)
}
