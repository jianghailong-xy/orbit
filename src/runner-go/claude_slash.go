package main

import (
	"os"
	"path/filepath"
	"strings"
	"sync"
)

// Headless slash-command eligibility for `claude -p --input-format stream-json`.
//
// Claude Code leaves its TUI slash-command table active on stream-json user frames whenever byte 0 is `/`:
// a prose message that begins with a command name Claude cannot run headlessly (`/help got a reply, check again`,
// `/login page fails`, `/plan how to migrate`, `/diff looks wrong`, `/status endpoint returns 500`) is
// intercepted in zero turns with `local_command_outcome: {"kind":"unavailable_headless"}`
// ("/help isn't available in this environment."), and `/new …` or `/clear …` resets the conversation behind
// Orbit's back instead of reaching the model.
//
// Claude's own `system`/`init` frame already separates the commands and skills this headless session can
// run (`slash_commands` + `skills`, minus `terminal_slash_commands` that are not skills). Anything outside
// that set (and not an on-disk `.claude`/`.agents` command or skill) is ordinary user text: the runner
// attaches pending shell/reset notes as usual and prefixes a single leading space when byte 0 would still
// be `/`, so Claude hands the prompt straight to the model while Orbit's transcript keeps the user's text
// verbatim.

// claudeBuiltinTerminalOnly are commands Claude Code lists inside `slash_commands` while also marking them
// in `terminal_slash_commands` (excluding skills such as `doctor`, which expand into a model turn).
var claudeBuiltinTerminalOnly = map[string]bool{
	"color":          true,
	"focus":          true,
	"reload-plugins": true,
}

// claudeBuiltinHeadlessUnavailable is the cold-boot fallback used only before any `init` handshake has
// populated the session's or runner's slash registry (for example, turn 1 on a freshly enrolled machine
// whose background probe has not completed yet). On-disk commands and skills are checked ahead of this
// table, so a repository skill such as `.agents/skills/upgrade/SKILL.md` still runs as `/upgrade`.
var claudeBuiltinHeadlessUnavailable = map[string]bool{
	"add-dir":            true,
	"bashes":             true,
	"btw":                true,
	"bug":                true,
	"color":              true,
	"copy":               true,
	"desktop":            true,
	"diff":               true,
	"exit":               true,
	"export":             true,
	"feedback":           true,
	"focus":              true,
	"fork":               true,
	"help":               true,
	"hooks":              true,
	"ide":                true,
	"keybindings":        true,
	"login":              true,
	"logout":             true,
	"memory":             true,
	"mobile":             true,
	"new":                true,
	"passes":             true,
	"permissions":        true,
	"plan":               true,
	"privacy-settings":   true,
	"quit":               true,
	"rate-limit-options": true,
	"release-notes":      true,
	"reload-plugins":     true,
	"remote-control":     true,
	"resume":             true,
	"rewind":             true,
	"sandbox":            true,
	"status":             true,
	"stickers":           true,
	"tasks":              true,
	"terminal-setup":     true,
	"theme":              true,
	"upgrade":            true,
	"vim":                true,
}

// claudeSlashCommandToken splits a leading `/name` command token (at byte 0, matching the composer's
// ASCII command-word grammar) and any trimmed text following it. Paths (`/root/x`), comments (`// todo`),
// bare `/`, leading-whitespace text (` /help`) and non-ASCII words all return ("", "").
func claudeSlashCommandToken(text string) (name, rest string) {
	if len(text) < 2 || text[0] != '/' {
		return "", ""
	}
	head := text
	if i := strings.IndexAny(text, " \t\r\n"); i >= 0 {
		head, rest = text[:i], strings.TrimSpace(text[i:])
	}
	name = head[1:]
	if name == "" || !isClaudeCommandStart(name[0]) {
		return "", ""
	}
	for i := 1; i < len(name); i++ {
		if !isClaudeCommandChar(name[i]) {
			return "", ""
		}
	}
	return name, rest
}

func isClaudeCommandStart(b byte) bool {
	return (b >= 'A' && b <= 'Z') || (b >= 'a' && b <= 'z') || (b >= '0' && b <= '9')
}

func isClaudeCommandChar(b byte) bool {
	return isClaudeCommandStart(b) || b == '_' || b == '.' || b == ':' || b == '-'
}

// claudeSessionSlashCommands tracks the runnable headless slash commands and skills announced by one
// `claude` process's `system`/`init` handshake.
type claudeSessionSlashCommands struct {
	mu      sync.RWMutex
	learned bool
	allowed map[string]bool
}

// noteInit records a top-level `system`/`init` frame. An empty handshake (as emitted by scripted unit-test
// stand-ins that do not enumerate commands) leaves the tracker unlearned so generic `/compact` assertions
// keep exercising the raw pass-through path.
func (s *claudeSessionSlashCommands) noteInit(msg map[string]interface{}) {
	if msg["type"] != "system" || msg["subtype"] != "init" || msg["parent_tool_use_id"] != nil {
		return
	}
	commands := stringsFromJSON(msg["slash_commands"])
	skills := stringsFromJSON(msg["skills"])
	if len(commands) == 0 && len(skills) == 0 {
		return
	}
	terminalOnly := stringsFromJSON(msg["terminal_slash_commands"])

	skillSet := make(map[string]bool, len(skills))
	allowed := make(map[string]bool, len(commands)+len(skills))
	for _, raw := range skills {
		if n := strings.TrimSpace(raw); n != "" && !strings.HasPrefix(n, "__") {
			skillSet[n] = true
			allowed[n] = true
		}
	}
	termSet := make(map[string]bool, len(terminalOnly))
	for _, raw := range terminalOnly {
		if n := strings.TrimSpace(raw); n != "" && !skillSet[n] {
			termSet[n] = true
		}
	}
	for _, raw := range commands {
		n := strings.TrimSpace(raw)
		if n == "" || strings.HasPrefix(n, "__") || termSet[n] || claudeBuiltinTerminalOnly[n] && !skillSet[n] {
			continue
		}
		allowed[n] = true
	}

	s.mu.Lock()
	s.learned = true
	s.allowed = allowed
	s.mu.Unlock()
}

// isRunnableCommand reports whether text begins with a slash command or skill that this headless Claude
// session can execute. When false, any leading `/name` is prose meant for the model.
func (s *claudeSessionSlashCommands) isRunnableCommand(text, execDir, scratchDir string) bool {
	name, rest := claudeSlashCommandToken(text)
	if name == "" {
		return false
	}
	// `/clear` and `/new` take no arguments; trailing words (`/clear button is broken`, `/new got a reply`)
	// are prose and must never reset the conversation.
	if (name == "clear" || name == "new") && rest != "" {
		return false
	}

	s.mu.RLock()
	learned := s.learned
	inSession := s.allowed[name]
	s.mu.RUnlock()
	if learned {
		return inSession || claudeHasDiskSlashAsset(name, execDir, scratchDir)
	}

	// Before this process's `init` arrives (turn 1): honour custom commands and skills on disk for this
	// checkout, the user's home, and Orbit's managed playbooks plugin first.
	if claudeHasDiskSlashAsset(name, execDir, scratchDir) {
		return true
	}
	if name == "compact" {
		return true
	}
	if !slashReg.emptyFor(providerClaude) {
		if claudeBuiltinTerminalOnly[name] && !slashReg.hasSkillFor(providerClaude, name) {
			return false
		}
		return slashReg.hasFor(providerClaude, name)
	}
	return !claudeBuiltinHeadlessUnavailable[name]
}

// claudeHasDiskSlashAsset checks whether `name` resolves to an on-disk command or skill in the user's
// global configuration, the session's checkout, or Orbit's managed plugin directory.
func claudeHasDiskSlashAsset(name, execDir, scratchDir string) bool {
	roots := []string{expandTilde(userHome()), execDir}
	for _, root := range roots {
		if root == "" {
			continue
		}
		if claudeCommandFileExists(filepath.Join(root, ".claude", "commands"), name) {
			return true
		}
		if claudeSkillDirHas(filepath.Join(root, ".claude", "skills"), name) ||
			claudeSkillDirHas(filepath.Join(root, ".agents", "skills"), name) {
			return true
		}
	}
	if scratchDir != "" {
		pluginSkills := filepath.Join(scratchDir, "orbit-plugin", "skills")
		if claudeSkillDirHas(pluginSkills, name) {
			return true
		}
		if sub, ok := strings.CutPrefix(name, claudeManagedPluginName+":"); ok && sub != "" {
			if claudeSkillDirHas(pluginSkills, sub) {
				return true
			}
		}
	}
	return false
}

func claudeCommandFileExists(commandsDir, name string) bool {
	parts := strings.Split(name, ":")
	for _, p := range parts {
		if p == "" || p == "." || p == ".." || strings.ContainsAny(p, `/\`) {
			return false
		}
	}
	target := filepath.Join(append([]string{commandsDir}, parts...)...) + ".md"
	info, err := os.Stat(target)
	return err == nil && !info.IsDir()
}

func claudeSkillDirHas(skillsDir, name string) bool {
	if name == "" || strings.ContainsAny(name, `/\:`) || name == "." || name == ".." {
		// Namespaced skills (`plugin:skill`) come from plugins rather than a flat skills dir,
		// unless a SKILL.md frontmatter declares the full name explicitly.
		return claudeSkillFrontmatterHas(skillsDir, name)
	}
	direct := filepath.Join(skillsDir, name, "SKILL.md")
	if info, err := os.Stat(direct); err == nil && !info.IsDir() {
		fmName, _ := readFrontmatter(direct)
		if fmName == "" || fmName == name {
			return true
		}
	}
	return claudeSkillFrontmatterHas(skillsDir, name)
}

func claudeSkillFrontmatterHas(skillsDir, name string) bool {
	entries, err := os.ReadDir(skillsDir)
	if err != nil {
		return false
	}
	for _, e := range entries {
		if !e.IsDir() {
			continue
		}
		fmName, _ := readFrontmatter(filepath.Join(skillsDir, e.Name(), "SKILL.md"))
		if fmName == name {
			return true
		}
	}
	return false
}
