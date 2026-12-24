package mountfs

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"os"
	"path"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode/utf8"
)

// What the mount hides and what it only reads (plan §3.4, §6.2.3): `.git` and its aliases, the
// exclude list, the local directories, S22's fixed denied names and the denied paths computed from
// git's configuration. Embedded repositories are found by the walk, since they are a property of a
// directory and not of a name.

const (
	// MaxExcludes and MaxLocals are §6.2.3's caps on a mount's two lists.
	MaxExcludes = 64
	MaxLocals   = 16
	// maxExcludeBytes keeps OPEN, which carries every pattern, far inside one message.
	maxExcludeBytes = 1024
)

// fixedDenied is S22's list (plan §1.1), each name in its canonical form (§3.4). A name matches a
// directory or a file, at any depth. `.github/workflows` and `.github/actions` are below.
var fixedDenied = map[string]bool{
	// Engine and agent configuration.
	".claude": true, ".mcp.json": true, "claude.md": true, "claude.local.md": true, "agents.md": true,
	"agents.override.md": true, "gemini.md": true, ".agents": true, ".codex": true, ".cursor": true,
	".cursorrules": true, ".gemini": true, ".kimi": true, ".kimi-code": true, ".opencode": true,
	"opencode.json": true, "opencode.jsonc": true, ".dsh": true, ".antigravity": true, ".orbit": true,
	// Git hooks and git's own files.
	".husky": true, ".githooks": true, ".gitmodules": true,
	// Hook managers' files.
	"lefthook.yml": true, ".lefthook.yml": true, "lefthook-local.yml": true, ".pre-commit-config.yaml": true,
	".overcommit.yml": true,
	// What runs when a folder is opened.
	".envrc": true, ".vscode": true, ".idea": true, ".devcontainer": true, ".mise.toml": true, "mise.toml": true,
	// CI.
	".gitlab-ci.yml": true, ".circleci": true, ".buildkite": true, "azure-pipelines.yml": true,
}

// deniedUnderGithub are the two CI names that are denied only under `.github`.
var deniedUnderGithub = map[string]bool{"workflows": true, "actions": true}

// An excludePattern is one pattern of the exclude list: gitignore's syntax without negation.
type excludePattern struct {
	segs     []string // matched against canonical components; "**" spans any number of them
	anchored bool     // holds a "/" at its start or inside: matched from the worktree's root
	dirOnly  bool     // ended in "/": matches directories only
}

// parseExcludes checks and compiles the exclude list (§6.2.3). A pattern matches canonical forms,
// so it is folded the same way; its syntax characters are ASCII and survive that.
func parseExcludes(patterns []string) ([]excludePattern, error) {
	if len(patterns) > MaxExcludes {
		return nil, fmt.Errorf("A mount takes at most %d exclude patterns; %d were given.", MaxExcludes, len(patterns))
	}
	out := make([]excludePattern, 0, len(patterns))
	for _, raw := range patterns {
		if raw == "" || len(raw) > maxExcludeBytes {
			return nil, fmt.Errorf("The exclude pattern %q must be 1 to %d bytes long.", raw, maxExcludeBytes)
		}
		if strings.HasPrefix(raw, "!") {
			return nil, fmt.Errorf("The exclude pattern %q starts with \"!\": an exclude list only hides, so a negated pattern is refused.", raw)
		}
		if strings.ContainsRune(raw, 0) || !utf8.ValidString(raw) {
			return nil, fmt.Errorf("The exclude pattern %q is not valid UTF-8 text.", raw)
		}
		p := excludePattern{}
		s := foldPattern(raw)
		if strings.HasSuffix(s, "/") {
			p.dirOnly = true
			s = strings.TrimRight(s, "/")
		}
		if strings.HasPrefix(s, "/") {
			p.anchored = true
			s = strings.TrimLeft(s, "/")
		}
		if s == "" {
			return nil, fmt.Errorf("The exclude pattern %q names no file or directory.", raw)
		}
		p.segs = strings.Split(s, "/")
		if len(p.segs) > 1 {
			p.anchored = true
		}
		for _, seg := range p.segs {
			if seg == "" {
				return nil, fmt.Errorf("The exclude pattern %q holds an empty path component.", raw)
			}
			if seg == "**" {
				continue
			}
			if _, err := path.Match(globOf(seg), ""); err != nil {
				return nil, fmt.Errorf("The exclude pattern %q is not a valid pattern.", raw)
			}
		}
		out = append(out, p)
	}
	return out, nil
}

// foldPattern gives a pattern the case and normalization of canonical names, leaving its syntax.
func foldPattern(s string) string {
	if isASCII(s) {
		return strings.ToLower(s)
	}
	// canonical's own folding, without its cut at ":" and its trim, which would eat syntax.
	parts := strings.Split(s, "/")
	for i, part := range parts {
		parts[i] = foldOnly(part)
	}
	return strings.Join(parts, "/")
}

// globOf turns gitignore's "[!…]" into path.Match's "[^…]".
func globOf(seg string) string { return strings.ReplaceAll(seg, "[!", "[^") }

func segMatch(seg, name string) bool {
	ok, err := path.Match(globOf(seg), name)
	return err == nil && ok
}

// matches reports whether the pattern matches the path given by canonical components.
func (p excludePattern) matches(canon []string, isDir bool) bool {
	if p.dirOnly && !isDir {
		return false
	}
	if !p.anchored {
		return segMatch(p.segs[0], canon[len(canon)-1])
	}
	return matchSegs(p.segs, canon)
}

func matchSegs(segs, comps []string) bool {
	// Track matching prefixes once per segment. Several ** patterns must
	// not multiply the work of checking a single bounded path.
	match := make([]bool, len(comps)+1)
	match[0] = true
	for i, seg := range segs {
		if seg == "**" {
			for j := 1; j <= len(comps); j++ {
				if i == len(segs)-1 && match[j-1] {
					return true // a trailing ** needs at least one component
				}
				match[j] = match[j] || match[j-1]
			}
			if i == len(segs)-1 {
				return false
			}
			continue
		}
		for j := len(comps); j > 0; j-- {
			match[j] = match[j-1] && segMatch(seg, comps[j-1])
		}
		match[0] = false
	}
	return match[len(comps)]
}

// parseLocals checks the local directories (§6.2.3): relative paths that pass §3.3's rules, none
// the root itself and none through a name the mount hides.
func parseLocals(dirs []string, rootLen, maxFullPath int) ([]Path, error) {
	if len(dirs) > MaxLocals {
		return nil, fmt.Errorf("A mount takes at most %d local directories; %d were given.", MaxLocals, len(dirs))
	}
	out := make([]Path, 0, len(dirs))
	for _, raw := range dirs {
		trimmed := strings.TrimRight(raw, "/")
		if trimmed == "" || strings.HasPrefix(trimmed, "/") {
			return nil, fmt.Errorf("The local directory %q must be a path relative to the worktree's root, and not the root itself.", raw)
		}
		comps := Path(strings.Split(trimmed, "/"))
		for _, c := range comps {
			if !validName(c) || !portableName(c) {
				return nil, fmt.Errorf("The local directory %q holds a component that is not a portable name.", raw)
			}
			if hiddenName(canonical(c)) {
				return nil, fmt.Errorf("The local directory %q is inside .git, which the mount never shows.", raw)
			}
		}
		if checkCaps(rootLen, maxFullPath, comps) != OK {
			return nil, fmt.Errorf("The local directory %q is too long or too deep.", raw)
		}
		out = append(out, comps)
	}
	return out, nil
}

// LocalKey is the key a sandbox keeps a worktree's local directories under (§6.2.3): 16
// hexadecimal digits of a SHA-256 over the runner's id and the worktree's root path. It names
// nothing: it is not a path and not a secret.
func LocalKey(runnerID, root string) [16]byte {
	sum := sha256.Sum256([]byte(runnerID + "\x00" + root))
	var key [16]byte
	hex.Encode(key[:], sum[:8])
	return key
}

// A policy holds one mount's lists, fixed for its life.
type policy struct {
	excludes []excludePattern
	locals   [][]string // canonical components
}

func newPolicy(excludes []excludePattern, locals []Path) *policy {
	p := &policy{excludes: excludes}
	for _, l := range locals {
		p.locals = append(p.locals, canonicalPath(l))
	}
	return p
}

func canonicalPath(comps Path) []string {
	out := make([]string, len(comps))
	for i, c := range comps {
		out[i] = canonical(c)
	}
	return out
}

// hiddenAt returns the index of the first component the mount does not show (`.git` in any alias,
// an excluded path, a local directory), or -1. lastIsDir says what the last component is, or would
// be once made: a pattern that ends in "/" hides directories only.
func (p *policy) hiddenAt(canon []string, lastIsDir bool) int {
	for i := range canon {
		if hiddenName(canon[i]) {
			return i
		}
		isDir := lastIsDir || i < len(canon)-1
		prefix := canon[:i+1]
		for _, pat := range p.excludes {
			if pat.matches(prefix, isDir) {
				return i
			}
		}
		for _, l := range p.locals {
			if equalStrings(l, prefix) {
				return i
			}
		}
	}
	return -1
}

// hiddenLast is hiddenAt for the last component alone, for a path whose directory is already
// known to be shown.
func (p *policy) hiddenLast(canon []string, isDir bool) bool {
	if len(canon) == 0 {
		return false
	}
	if hiddenName(canon[len(canon)-1]) {
		return true
	}
	for _, pat := range p.excludes {
		if pat.matches(canon, isDir) {
			return true
		}
	}
	for _, l := range p.locals {
		if equalStrings(l, canon) {
			return true
		}
	}
	return false
}

// holdsLocal reports whether a local directory lies at or under the given path: a rename of that
// directory would carry the place of a local directory away.
func (p *policy) holdsLocal(canon []string) bool {
	for _, l := range p.locals {
		if hasPrefix(l, canon) {
			return true
		}
	}
	return false
}

func equalStrings(a, b []string) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}

func hasPrefix(comps, prefix []string) bool {
	return len(comps) >= len(prefix) && equalStrings(comps[:len(prefix)], prefix)
}

// denied reports whether a path has a component the mount only reads (E31, E32): one of S22's
// names at any depth, or a computed denied path as its prefix.
func denied(canon []string, computed [][]string) bool {
	for i, c := range canon {
		if fixedDenied[c] {
			return true
		}
		if i > 0 && canon[i-1] == ".github" && deniedUnderGithub[c] {
			return true
		}
	}
	for _, d := range computed {
		if hasPrefix(canon, d) {
			return true
		}
	}
	return false
}

// holdsDenied reports whether a directory at the given path would carry a computed denied path
// with it if it moved: the subtree walk of a rename sees the fixed names by itself (E33).
func holdsDenied(canon []string, computed [][]string) bool {
	for _, d := range computed {
		if hasPrefix(d, canon) {
			return true
		}
	}
	return false
}

// ---- the computed denied paths (§3.4, §6.7.7) ----

// gitCheckEvery is how long the computed denied paths stand before current() stats the
// configuration files again (fuse-optimization plan A4c, accepted by the owner on 2026-12-09):
// a configuration change that denies a path governs mutations from at most this long after it.
const gitCheckEvery = 50 * time.Millisecond

// gitConfig reads the effective git configuration of the worktree and derives the denied paths it
// names. Before every mutating request the file server asks current(), which stats the files that
// answered, at most once per gitCheckEvery, and reads again when one changed: there is no watcher.
type gitConfig struct {
	root        string                 // the worktree's root
	home        string                 // for "~/"
	list        func() ([]byte, error) // `git config --list --show-origin -z`, in the worktree
	head        string                 // the repository's HEAD, on which includeIf "onbranch:" depends
	configFiles []string               // include configured paths even while they have no entries
	now         func() time.Time

	mu       sync.Mutex
	loaded   bool
	checked  time.Time // when the signatures were last found unchanged, or taken for a read
	watched  map[string]fileSig
	computed [][]string
}

// A fileSig is what §6.7.7 compares of a watched path: for a file, its identity, size and mtime;
// for a directory (watched only as an ancestor of a configured path to catch replacement by a
// symlink or another directory), its type and identity alone, since creating or removing unrelated
// children updates a directory's mtime and size; for a symlink or Windows reparse point, its link
// target together with its resolved target's signature; nil info when absent.
type fileSig struct {
	info   os.FileInfo
	link   bool
	target string
}

func sigOf(name string) fileSig {
	linfo, err := os.Lstat(name)
	if err != nil {
		return fileSig{}
	}
	if linfo.Mode()&(os.ModeSymlink|os.ModeIrregular) != 0 {
		target, _ := os.Readlink(name)
		info, _ := os.Stat(name)
		return fileSig{info: info, link: true, target: target}
	}
	return fileSig{info: linfo}
}

func (a fileSig) same(b fileSig) bool {
	if a.link != b.link || a.target != b.target {
		return false
	}
	if a.info == nil || b.info == nil {
		return a.info == nil && b.info == nil
	}
	if a.info.Mode().Type() != b.info.Mode().Type() || !os.SameFile(a.info, b.info) {
		return false
	}
	if a.info.IsDir() {
		return true
	}
	return a.info.Size() == b.info.Size() && a.info.ModTime().Equal(b.info.ModTime())
}

// current returns the computed denied paths, reading the configuration again if any file it came
// from changed since the last read.
func (g *gitConfig) current() ([][]string, error) {
	g.mu.Lock()
	defer g.mu.Unlock()
	now := g.now()
	if g.loaded {
		if d := now.Sub(g.checked); d >= 0 && d < gitCheckEvery {
			return g.computed, nil
		}
		changed := false
		for name, sig := range g.watched {
			if !sigOf(name).same(sig) {
				changed = true
				break
			}
		}
		if !changed {
			g.checked = now
			return g.computed, nil
		}
	}
	// Signatures are taken before the read, so a change during it is seen at the next request.
	watched := map[string]fileSig{}
	watch := func(name string) {
		if _, recorded := watched[name]; name != "" && !recorded {
			watched[name] = sigOf(name)
		}
	}
	watch(g.head)
	watch("/etc/gitconfig")
	if g.home != "" {
		watch(filepath.Join(g.home, ".gitconfig"))
		watch(filepath.Join(g.home, ".config", "git", "config"))
	}
	for _, file := range g.configFiles {
		watch(file)
	}
	if g.head != "" {
		watch(filepath.Join(filepath.Dir(g.head), "config.worktree"))
	}
	out, err := g.list()
	if err != nil {
		return nil, err
	}
	resolvedRoot := g.root
	if r, err := filepath.EvalSymlinks(g.root); err == nil {
		resolvedRoot = r
	}
	inside := func(abs string) ([]string, bool) {
		if rel, ok := insideRoot(g.root, abs); ok {
			return rel, true
		}
		if resolvedRoot != g.root {
			return insideRoot(resolvedRoot, abs)
		}
		return nil, false
	}
	var computed [][]string
	add := func(abs string) {
		watch(abs)
		var first []string
		var hasFirst bool
		if rel, ok := inside(abs); ok {
			computed = append(computed, rel)
			first, hasFirst = rel, true
		}
		// A configured pathname may traverse a symlink. Protect both the
		// named location and its target, even when a suffix is still absent.
		for prefix := abs; ; prefix = filepath.Dir(prefix) {
			if resolved, err := filepath.EvalSymlinks(prefix); err == nil {
				if resolved != prefix {
					suffix, _ := filepath.Rel(prefix, abs)
					if rel, ok := inside(filepath.Join(resolved, suffix)); ok && (!hasFirst || !slices.Equal(rel, first)) {
						computed = append(computed, rel)
					}
				}
				break
			}
			if filepath.Dir(prefix) == prefix {
				break
			}
			watch(filepath.Dir(prefix))
		}
	}
	fields := bytes.Split(out, []byte{0})
	for i := 0; i+1 < len(fields); i += 2 {
		origin, entry := string(fields[i]), string(fields[i+1])
		originFile := ""
		if strings.HasPrefix(origin, "file:") {
			originFile = g.abs(strings.TrimPrefix(origin, "file:"), g.root)
			watch(originFile)
		}
		key, value, _ := strings.Cut(entry, "\n")
		switch classifyGitKey(key) {
		case gitKeyHooksPath:
			if value != "" {
				add(g.abs(value, g.root))
			}
		case gitKeyInclude:
			if value != "" {
				base := g.root
				if originFile != "" {
					base = filepath.Dir(originFile)
				}
				target := g.abs(value, base)
				watch(target)
				add(target)
			}
		case gitKeyProgram:
			// A bare command name without a path separator (e.g. core.editor = vim,
			// credential.helper = store) is resolved on PATH or as a git builtin, not
			// against the worktree root.
			if word := firstWord(value); word != "" && strings.ContainsAny(word, "/\\") {
				add(g.abs(word, g.root))
			}
		}
	}
	g.watched, g.computed, g.loaded, g.checked = watched, computed, true, now
	return computed, nil
}

// abs resolves a configured path: "~/" against the home directory, a relative one against base.
func (g *gitConfig) abs(p, base string) string {
	if strings.HasPrefix(p, "~/") && g.home != "" {
		return filepath.Join(g.home, p[2:])
	}
	if filepath.IsAbs(p) {
		return filepath.Clean(p)
	}
	return filepath.Join(base, p)
}

// insideRoot returns a cleaned absolute path's canonical components below root.
func insideRoot(root, abs string) ([]string, bool) {
	rel, err := filepath.Rel(root, abs)
	if err != nil || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
		return nil, false
	}
	if rel == "." {
		return nil, true // core.hooksPath may name the root itself
	}
	return canonicalPath(strings.Split(filepath.ToSlash(rel), "/")), true
}

const (
	gitKeyOther = iota
	gitKeyHooksPath
	gitKeyInclude
	gitKeyProgram
)

// classifyGitKey sorts a configuration key into what §3.4 derives from it.
func classifyGitKey(key string) int {
	first, last := strings.IndexByte(key, '.'), strings.LastIndexByte(key, '.')
	if first < 0 {
		return gitKeyOther
	}
	section, variable, sub := strings.ToLower(key[:first]), strings.ToLower(key[last+1:]), first != last
	switch section {
	case "core":
		if sub {
			return gitKeyOther
		}
		switch variable {
		case "hookspath":
			return gitKeyHooksPath
		case "fsmonitor", "sshcommand", "editor", "pager":
			return gitKeyProgram
		}
	case "include":
		if !sub && variable == "path" {
			return gitKeyInclude
		}
	case "includeif":
		if sub && variable == "path" {
			return gitKeyInclude
		}
	case "sequence":
		if !sub && variable == "editor" {
			return gitKeyProgram
		}
	case "gpg":
		if variable == "program" {
			return gitKeyProgram
		}
	case "credential":
		if variable == "helper" {
			return gitKeyProgram
		}
	case "diff":
		if (!sub && variable == "external") || (sub && (variable == "command" || variable == "textconv")) {
			return gitKeyProgram
		}
	case "merge":
		if sub && variable == "driver" {
			return gitKeyProgram
		}
	case "filter":
		if sub && (variable == "clean" || variable == "smudge" || variable == "process") {
			return gitKeyProgram
		}
	}
	return gitKeyOther
}

// firstWord is the program a command line names: its first word, without the "!" git allows in
// front of a shell command and without the quotes around a path that holds spaces.
func firstWord(command string) string {
	s := strings.TrimLeft(strings.TrimSpace(command), "!")
	s = strings.TrimSpace(s)
	if s == "" {
		return ""
	}
	if s[0] == '"' || s[0] == '\'' {
		if end := strings.IndexByte(s[1:], s[0]); end >= 0 {
			return s[1 : 1+end]
		}
		return s[1:]
	}
	if i := strings.IndexAny(s, " \t"); i >= 0 {
		return s[:i]
	}
	return s
}

// ValidateOptions checks the two lists before allocating a sandbox or opening
// its relay. New also checks local paths against the actual root's path limit.
func ValidateOptions(excludes, locals []string) error {
	if _, err := parseExcludes(excludes); err != nil {
		return err
	}
	_, err := parseLocals(locals, 0, 4095)
	return err
}
