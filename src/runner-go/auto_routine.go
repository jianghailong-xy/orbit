package main

import (
	"path/filepath"
	"regexp"
	"strings"
)

// autoSandboxHighImpact is matched only with the sandbox in force. Besides git's network verbs and secret
// directories it names the common package installs (a bare `yarn` installs too) and the programs that act
// outside the sandbox on its behalf: osascript drives other apps, kubectl talks to a cluster.
var autoSandboxHighImpact = regexp.MustCompile(`(?i)(?:\.ssh|\.aws|\bgit(?:\s+[^;|&\n]+)*\s+(?:push|fetch|pull|clone)\b|` +
	`\b(?:npm|pnpm|bun)(?:\s+[^;|&\n]+)*\s+(?:i|install|ci|add)\b|\byarn(?:\s+[^;|&\n]+)*\s+(?:install|add)\b|\byarn\s*(?:$|[;|&)\n])|` +
	`\b(?:pip[0-9.]*|pipx|uv)(?:\s+[^;|&\n]+)*\s+(?:install|add)\b|\bbrew(?:\s+[^;|&\n]+)*\s+(?:install|reinstall|upgrade)\b|` +
	`\bgem(?:\s+[^;|&\n]+)*\s+install\b|\bcargo(?:\s+[^;|&\n]+)*\s+(?:install|add)\b|\bgo(?:\s+[^;|&\n]+)*\s+(?:install|get)\b|` +
	`\b(?:osascript|kubectl)\b)`)

// autoGitWorktreeList is the read-only listing of a repository's worktrees. Codex's Auto list
// refuses every `git worktree` subcommand; with the sandbox in force the listing is routine.
var autoGitWorktreeList = regexp.MustCompile(`\bgit\s+worktree\s+list\b`)

// autoRoutineCommand decides whether Auto mode may run a shell command without
// asking a person. Without the OS sandbox in force it keeps the conservative
// unsandboxed policy; with the sandbox in force the OS refuses writes outside
// the writable roots, so a command may name a path outside the workspace to
// read it, while any high-impact marker anywhere in the command (including
// inline scripts, $(…) substitutions, or unterminated heredocs) still goes to
// an approval card.
func autoRoutineCommand(command, workspace string, sandboxInForce bool) bool {
	command = strings.TrimSpace(command)
	if command == "" || !filepath.IsAbs(workspace) {
		return false
	}
	if sandboxInForce {
		if autoSandboxHighImpact.MatchString(command) {
			return false
		}
		// Normalize script string arguments as well as shell words, so e.g. ['git', 'push']
		// and os.system("git push") meet the same markers as a shell invocation.
		text := strings.Join(strings.Fields(strings.NewReplacer("'", " ", "\"", " ", "(", ";", ")", " ",
			"[", ";", "]", " ", ",", " ").Replace(command)), " ")
		tempRoots := dshWritableRoots(workspace)[1:]
		if codexAutoCommandNeedsApprovalWithInline(autoGitWorktreeList.ReplaceAllString(command, "git-worktree-list"), tempRoots, true) ||
			codexAutoCommandNeedsApprovalWithInline(autoGitWorktreeList.ReplaceAllString(text, "git-worktree-list"), tempRoots, true) ||
			autoSandboxHighImpact.MatchString(text) || dshContainerCommand.MatchString(text) {
			return false
		}
		for _, pattern := range dshToolGatePatterns {
			if pattern.MatchString(command) || pattern.MatchString(text) {
				return false
			}
		}
		// Retain fail-closed handling of an unterminated here-document without changing DSH.
		lines := strings.Split(command, "\n")
		for i := 0; i < len(lines); i++ {
			line := lines[i]
			for _, match := range dshHeredoc.FindAllStringSubmatchIndex(line, -1) {
				delimiter := line[match[2]:match[3]]
				trimTabs := strings.HasPrefix(line[match[0]:], "<<-")
				end := i + 1
				for ; end < len(lines); end++ {
					body := lines[end]
					if trimTabs {
						body = strings.TrimLeft(body, "\t")
					}
					if body == delimiter {
						break
					}
				}
				if end == len(lines) {
					return false
				}
				i = end
			}
		}
		return true
	}
	allowed, decided := codexAutoApproval(codexApprovalRequest{}, map[string]interface{}{"command": command, "cwd": workspace},
		codexAutoApprovalContext{workspaceRoots: []string{workspace}})
	return allowed && decided && dshToolGateMatch(command) == "" && !dshContainerCommand.MatchString(command) &&
		dshCommandStaysInWorkspace(command, workspace, workspace)
}
