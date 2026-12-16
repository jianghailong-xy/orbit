package main

import (
	"path/filepath"
	"regexp"
	"strings"

	"mvdan.cc/sh/v3/syntax"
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

// Check actual shell redirections, including those in pipelines and command
// substitutions. A quoted '>' in data is not an output operation.
func autoRedirectsWithinRoots(command, workspace string, extraRoots ...string) bool {
	if !strings.Contains(command, ">") {
		return true
	}
	tree, err := syntax.NewParser().Parse(strings.NewReader(command), "")
	if err != nil {
		return false
	}
	roots := append(dshWritableRoots(workspace), nonEmptyStrings(extraRoots...)...)
	allowed := true
	changedDir := false
	syntax.Walk(tree, func(node syntax.Node) bool {
		switch n := node.(type) {
		case *syntax.CallExpr:
			if len(n.Args) > 0 {
				switch n.Args[0].Lit() {
				case "cd", "pushd", "popd":
					changedDir = true
				}
			}
		case *syntax.Redirect:
			switch n.Op {
			case syntax.RdrOut, syntax.AppOut, syntax.ClbOut, syntax.RdrAll, syntax.AppAll, syntax.DplOut, syntax.RdrInOut:
				allowed = allowed && autoRedirectAllowed(n, workspace, roots, changedDir)
			}
		}
		return allowed
	})
	return allowed
}

var autoDescriptor = regexp.MustCompile(`^[0-9]+$`)

func autoRedirectAllowed(redir *syntax.Redirect, workspace string, roots []string, changedDir bool) bool {
	// Resolve literal words only. Expansions, globs and computed destinations
	// need a decision before the sandbox helper can receive an escape grant.
	var word strings.Builder
	for _, part := range redir.Word.Parts {
		switch p := part.(type) {
		case *syntax.Lit:
			if strings.ContainsAny(p.Value, `\*?[]{}`) || strings.HasPrefix(p.Value, "~") {
				return false
			}
			word.WriteString(p.Value)
		case *syntax.SglQuoted:
			if p.Dollar {
				return false
			}
			word.WriteString(p.Value)
		case *syntax.DblQuoted:
			if p.Dollar {
				return false
			}
			for _, inner := range p.Parts {
				lit, ok := inner.(*syntax.Lit)
				if !ok || strings.Contains(lit.Value, `\`) {
					return false
				}
				word.WriteString(lit.Value)
			}
		default:
			return false
		}
	}
	path := word.String()
	if redir.Op == syntax.DplOut && (path == "-" || autoDescriptor.MatchString(strings.TrimSuffix(path, "-"))) {
		return true
	}
	switch path {
	case "/dev/null", "/dev/stdout", "/dev/stderr":
		return true
	case "":
		return false
	}
	if fd, ok := strings.CutPrefix(path, "/dev/fd/"); ok && autoDescriptor.MatchString(fd) {
		return true
	}
	if !filepath.IsAbs(path) {
		if changedDir {
			return false
		}
		path = workspace + string(filepath.Separator) + path
	}
	// Resolve the parent before cleaning '..': a preceding symlink may
	// change which directory is its parent.
	if strings.Contains("/"+filepath.ToSlash(path)+"/", "/../") {
		parent, file := filepath.Split(path)
		real, err := filepath.EvalSymlinks(parent)
		if err != nil {
			return false
		}
		path = filepath.Join(real, file)
	}
	return pathWithinAny(path, roots)
}

// autoRoutineCommand decides whether Auto mode may run a shell command without
// asking a person. Without the OS sandbox in force it keeps the conservative
// unsandboxed policy; with the sandbox in force the OS refuses writes outside
// the writable roots, so a command may name a path outside the workspace to
// read it, while any high-impact marker anywhere in the command (including
// inline scripts, $(…) substitutions, or unterminated heredocs) still goes to
// an approval card.
func autoRoutineCommand(command, workspace string, sandboxInForce bool, extraRoots ...string) bool {
	command = strings.TrimSpace(command)
	if command == "" || !filepath.IsAbs(workspace) {
		return false
	}
	if sandboxInForce {
		if autoSandboxHighImpact.MatchString(command) || !autoRedirectsWithinRoots(command, workspace, extraRoots...) {
			return false
		}
		// Normalize script string arguments as well as shell words, so e.g. ['git', 'push']
		// and os.system("git push") meet the same markers as a shell invocation.
		text := strings.Join(strings.Fields(strings.NewReplacer("'", " ", "\"", " ", "(", ";", ")", " ",
			"[", ";", "]", " ", ",", " ").Replace(command)), " ")
		// The markers read the line with its quotes and backslashes taken out too, as the shell reads the
		// words: g''it push, git pu\sh and d\ocker run name git push and docker run.
		bare := strings.NewReplacer("'", "", "\"", "", `\`, "").Replace(command)
		tempRoots := append(dshWritableRoots(workspace)[1:], nonEmptyStrings(extraRoots...)...)
		if codexAutoCommandNeedsApprovalWithInline(autoGitWorktreeList.ReplaceAllString(command, "git-worktree-list"), tempRoots, true) ||
			codexAutoCommandNeedsApprovalWithInline(autoGitWorktreeList.ReplaceAllString(text, "git-worktree-list"), tempRoots, true) ||
			autoSandboxHighImpact.MatchString(text) || dshContainerCommand.MatchString(text) ||
			autoSandboxHighImpact.MatchString(bare) || dshContainerCommand.MatchString(bare) {
			return false
		}
		for _, pattern := range dshToolGatePatterns {
			if pattern.MatchString(command) || pattern.MatchString(text) || pattern.MatchString(bare) {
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
	return routineShellCommandAllowed(command, workspace, workspace, extraRoots...)
}
