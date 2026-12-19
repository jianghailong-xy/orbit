package main

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"slices"
	"strings"
	"sync"
)

// dshPermissionPolicy is what an Orbit permission mode means on DeepSeek Harness 0.2.0-rc.2,
// as measured by the P4 real-CLI scenarios (docs/evidence/deepseek-harness/p4/):
//
//   - read-only: native writes, including a command's writes, are denied by the file sandbox. The
//     tool may retry once with sandbox_permissions + justification, which is the only thing that
//     raises session/request_permission.
//   - workspace-write: writes inside the workspace and the temp directories run without asking;
//     anything wider is denied unless such an escalation is approved.
//   - MCP tools never raise a permission request, whatever their annotations say, and the file
//     sandbox does not confine the network; Orbit's tool gate (dshToolGatePlugin) asks before a
//     third-party MCP tool and before a command that acts on another system, in every mode.
//   - Auto answers every shell command's ask itself, an escalation or the tool gate's, as Claude
//     Code's Auto runs any command unasked; a third-party MCP tool and a file tool's escalation
//     outside the workspace and the uploads directory still ask.
//   - A subagent's escalation never reaches ACP and its tool calls are not projected, so the
//     Orbit overlay removes the subagent tools (dshAgentOverlay).
//
// Plan, Accept Edits and Bypass have no enforceable equivalent and are refused, here and by
// the server (P0 contract §5).
type dshPermissionPolicy struct {
	FileMode string // DSH_PERMISSION_MODE, fixed when the process starts
	// Ask sends an escalation to an Orbit approval card; otherwise it is rejected unasked.
	Ask bool
	// ThirdPartyMCP admits servers the agent configured. dsh asks before none of their tools (the
	// tool gate asks before each), so only a mode whose unapproved actions are allowed mounts them.
	ThirdPartyMCP bool
	// AutoAllows lets the runner allow, without a card, what Auto runs unasked: any shell command
	// (dshShellTool), escalated or asked about by the tool gate, and an edit in the uploads directory
	// (dshAutoUploadsEdit). Only Auto: in Default every write asks by design.
	AutoAllows bool
}

func dshPermissionPolicyFor(mode string) (dshPermissionPolicy, error) {
	switch mode {
	case "default":
		return dshPermissionPolicy{FileMode: "read-only", Ask: true}, nil
	case "dontAsk":
		return dshPermissionPolicy{FileMode: "read-only"}, nil
	case "auto", "":
		// An unset mode is the server's floor, Auto (apiserver common/permission-mode.ts).
		return dshPermissionPolicy{FileMode: "workspace-write", Ask: true, ThirdPartyMCP: true, AutoAllows: true}, nil
	}
	return dshPermissionPolicy{}, fmt.Errorf("DSH_PERMISSION_UNSUPPORTED: permission mode %q cannot be enforced by DeepSeek Harness; use Default, Auto or Don't Ask", mode)
}

const (
	dshAllowOnce  = "allow-once"
	dshRejectOnce = "reject-once"
)

// dshPermissionAsk is one session/request_permission joined to the tool call it names. dsh sends
// only the toolCallId, after draining that call's tool_call update.
type dshPermissionAsk struct {
	TurnID     string
	ToolCallID string
	Name       string
	Input      interface{}
}

// dshPermissionBridge answers dsh's approval requests. A request is answered once: allow-once
// only for an Orbit ALLOWED decision reached while its turn is still open, reject-once for a
// decision against it, cancelled otherwise. Closing the bridge (stop, settlement, transport
// loss) cancels every pending card, and the allow check and its write share one lock, so an
// answer that arrives after a stop can never reach dsh ahead of, or after, the cancellation.
type dshPermissionBridge struct {
	mu      sync.Mutex
	open    bool
	next    int
	pending map[int]context.CancelFunc
	wg      sync.WaitGroup
	policy  func() dshPermissionPolicy
	lookup  func(toolCallID string) (dshPermissionAsk, bool)
	decide  func(context.Context, dshPermissionAsk) string // option id, or "" for no decision
	reply   func(id interface{}, outcome map[string]interface{}) error
	emit    emitTurnFn
	// workspace is the session's canonical cwd, which a relative path an edit names is read from.
	workspace string
	// uploads is the session's uploads directory, outside the checkout: Claude Code and Codex take it as a
	// working directory of their own (--add-dir), so Auto writes there without a card here too.
	uploads string
	// subagent is a SubAgent's child claim; nil for a session. A read-only one's escalations are answered by its
	// parent's mode (readonlySubagentAnswer).
	subagent *ClaimedSession
}

func newDshPermissionBridge(policy func() dshPermissionPolicy, lookup func(string) (dshPermissionAsk, bool),
	decide func(context.Context, dshPermissionAsk) string, emit emitTurnFn) *dshPermissionBridge {
	return &dshPermissionBridge{pending: map[int]context.CancelFunc{}, policy: policy, lookup: lookup, decide: decide, emit: emit}
}

// begin opens the bridge for a prompt that is about to be written.
func (b *dshPermissionBridge) begin() {
	b.mu.Lock()
	b.open = true
	b.mu.Unlock()
}

// close stops answering with anything but cancelled, and withdraws every pending card.
func (b *dshPermissionBridge) close() {
	b.mu.Lock()
	b.open = false
	for id, cancel := range b.pending {
		cancel()
		delete(b.pending, id)
	}
	b.mu.Unlock()
}

func (b *dshPermissionBridge) wait() { b.wg.Wait() }

// hasPending reports whether at least one permission request is currently waiting for a decision.
func (b *dshPermissionBridge) hasPending() bool {
	if b == nil {
		return false
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	return len(b.pending) > 0
}

func dshPermissionOutcome(optionID string) map[string]interface{} {
	if optionID == "" {
		return map[string]interface{}{"outcome": "cancelled"}
	}
	return map[string]interface{}{"outcome": "selected", "optionId": optionID}
}

// request runs on the ACP reader. It never blocks on a human: the decision is awaited on its own
// goroutine, so updates and the prompt response keep flowing while a card is open.
func (b *dshPermissionBridge) request(id interface{}, params map[string]interface{}) {
	callID := firstString(mapValue(params["toolCall"]), "toolCallId")
	ask, known := b.lookup(callID)
	note := func(subtype, reason string) {
		b.emit(ask.TurnID, evSystem, map[string]interface{}{"subtype": subtype, "provider": providerDsh,
			"toolCallId": callID, "name": ask.Name, "reason": reason})
	}
	// The two option ids P0 recorded. Anything else is a contract change, never a default allow.
	offered := map[string]bool{}
	options, _ := params["options"].([]interface{})
	for _, raw := range options {
		offered[firstString(mapValue(raw), "optionId")] = true
	}
	b.mu.Lock()
	open := b.open
	b.mu.Unlock()
	parentAllows, parentDecided := readonlySubagentAnswer(b.subagent, ask.Name)
	switch {
	case !open:
		b.answer(id, "")
		return
	case !offered[dshAllowOnce] || !offered[dshRejectOnce]:
		note("permission_denied", "DeepSeek Harness offered unknown approval options")
		b.answer(id, "")
		return
	case !known:
		// Without the call's name and arguments there is nothing a person could approve.
		note("permission_denied", "approval requested for a tool call Orbit has not received")
		b.answer(id, dshRejectOnce)
		return
	case readonlySubagentRefusesEdit(b.subagent, ask.Name):
		note("permission_denied", "a read-only SubAgent does not edit files")
		b.answer(id, dshRejectOnce)
		return
	case !b.policy().Ask:
		note("permission_denied", "Don't Ask refuses without asking")
		b.answer(id, dshRejectOnce)
		return
	case parentDecided && !parentAllows:
		note("permission_denied", "the parent session's mode refuses without asking")
		b.answer(id, dshRejectOnce)
		return
	case parentDecided:
		b.mu.Lock()
		allowed := b.open
		if allowed {
			b.answer(id, dshAllowOnce)
		} else {
			b.answer(id, "")
		}
		b.mu.Unlock()
		if allowed {
			note("permission_auto_allowed", "the parent session's mode allows it")
		}
		return
	case b.policy().AutoAllows && dshAutoUploadsEdit(ask, b.workspace, b.uploads):
		b.mu.Lock()
		allowed := b.open
		if allowed {
			b.answer(id, dshAllowOnce)
		} else {
			b.answer(id, "")
		}
		b.mu.Unlock()
		if allowed {
			note("permission_auto_allowed", "Auto allows an edit in the session's uploads directory")
		}
		return
	case b.policy().AutoAllows && dshShellTool(ask.Name):
		// Allowed here, without a card, under the same lock as any other allow.
		b.mu.Lock()
		allowed := b.open
		if allowed {
			b.answer(id, dshAllowOnce)
		} else {
			b.answer(id, "")
		}
		b.mu.Unlock()
		if allowed {
			note("permission_auto_allowed", "Auto allows a shell command without asking")
		}
		return
	}
	ctx, cancel := context.WithCancel(context.Background())
	b.mu.Lock()
	if !b.open {
		b.mu.Unlock()
		cancel()
		b.answer(id, "")
		return
	}
	b.next++
	key := b.next
	b.pending[key] = cancel
	b.wg.Add(1)
	b.mu.Unlock()
	go func() {
		defer b.wg.Done()
		optionID := b.decide(ctx, ask)
		b.mu.Lock()
		defer b.mu.Unlock()
		if ctx.Err() != nil || !b.open {
			optionID = "" // stopped, settled or disconnected while the card was open
		}
		delete(b.pending, key)
		cancel()
		if err := b.reply(id, dshPermissionOutcome(optionID)); err != nil && !errors.Is(err, context.Canceled) {
			logln("dsh permission reply:", err)
		}
	}()
}

func (b *dshPermissionBridge) answer(id interface{}, optionID string) {
	if err := b.reply(id, dshPermissionOutcome(optionID)); err != nil {
		logln("dsh permission reply:", err)
	}
}

// bridgeDshPermission puts one escalation in front of a person as Orbit's approval card. Only
// ALLOWED allows, once; a card that cannot be filed or read is no decision at all.
func bridgeDshPermission(ctx context.Context, t *Transport, sessionID string, ask dshPermissionAsk) string {
	approvalID, err := t.createApproval(ctx, sessionID, map[string]interface{}{
		"toolName": ask.Name, "input": ask.Input, "toolUseId": ask.ToolCallID,
	})
	if err != nil {
		return ""
	}
	decision, err := awaitApprovalDecision(ctx, t, sessionID, approvalID)
	if err != nil {
		return ""
	}
	switch decision.Status {
	case "ALLOWED":
		return dshAllowOnce
	case "DENIED":
		return dshRejectOnce
	}
	return ""
}

// routineShellCommandAllowed is Auto's unsandboxed routine-command classifier (autoRoutineCommand),
// which Pi's Auto reads.
//
// It allows only a shell command that stays where the session works: its directory and every path
// it names are in the workspace or a temporary directory, and it is none of the high-impact commands
// Codex's Auto also leaves to a person (codexAutoApproval: pushes, fetches, installs, remote shells,
// inline interpreters, secret files, recursive deletes). A command this cannot read is not routine.
func routineShellCommandAllowed(command, cwd, workspace string, extraRoots ...string) bool {
	command = strings.TrimSpace(command)
	if command == "" || !filepath.IsAbs(workspace) {
		return false
	}
	if cwd == "" {
		cwd = workspace
	} else {
		if !filepath.IsAbs(cwd) {
			cwd = filepath.Join(workspace, cwd)
		}
		cwd = filepath.Clean(cwd)
	}
	roots := append([]string{workspace}, nonEmptyStrings(extraRoots...)...)
	allowed, decided := codexAutoApproval(codexApprovalRequest{}, map[string]interface{}{"command": command, "cwd": cwd},
		codexAutoApprovalContext{workspaceRoots: roots})
	return allowed && decided && dshToolGateMatch(command) == "" && !dshContainerCommand.MatchString(command) &&
		dshCommandStaysInWorkspace(command, cwd, workspace, extraRoots...)
}

// dshShellTool reports dsh's shell tool by the name its calls carry: bash, and on a Windows runner pwsh, which
// dsh 0.2.0-rc.2 gives a session there in its place (@deepseek-ai/dsh-tool-pwsh, the same arguments). A pwsh
// command is PowerShell, which only a Windows runner's guard reads (codexCommandInPowerShellHere).
func dshShellTool(name string) bool {
	return name == "bash" || name == "pwsh" && runtime.GOOS == "windows"
}

// dshAutoUploadsEdit reports whether one escalated write or edit by dsh's own file tools targets a file in the
// session's uploads directory, once links are resolved. dsh's file sandbox grants only the workspace and the temp
// areas, with no setting for another root; approving the escalation widens that one file operation, nothing else.
func dshAutoUploadsEdit(ask dshPermissionAsk, workspace, uploads string) bool {
	if ask.Name != "write" && ask.Name != "edit" {
		return false
	}
	input := mapValue(ask.Input)
	path := firstString(input, "file_path")
	if path == "" || firstString(input, "sandbox_permissions") == "" {
		return false
	}
	if !filepath.IsAbs(path) {
		if !filepath.IsAbs(workspace) {
			return false
		}
		path = filepath.Join(workspace, path)
	}
	return pathWithin(path, uploads) || pathWithinAny(path, driveGrantRoots())
}

// A container command is never a routine escalation: a test stack's docker runs unasked inside the
// sandbox, but one that needs to write outside it (its config, a context) may as well be a deploy.
var dshContainerCommand = regexp.MustCompile(dshCommandAt + `(?:docker|podman)\s`)

// dshToolGateRule names one kind of command that acts on another system, and the pattern that finds
// it in a command line.
type dshToolGateRule struct {
	Name    string `json:"name"`
	Pattern string `json:"pattern"`
}

// dshToolGateRules are the shell commands a DeepSeek Harness session asks about before they run, in
// every permission mode: ones that act on another system, which the file sandbox cannot see. The
// session's gate plugin (dshToolGatePlugin) asks before a command that matches one, and the runner
// answers the ask for the mode — a card in Default, an allow in Auto, a refusal in Don't Ask — and
// Auto's routine classifier never treats a matching command as routine. A pattern is matched
// against the command with commit messages removed (here-document bodies read as text, quoted git
// -m messages), and must mean the same in Go and in JavaScript, which receives these very strings:
// no lookarounds, no inline flags.
//
// Narrow on purpose. Without a reviewer every match is a person's time: these match none of the
// 1,518 sandboxed commands in this runner's dsh sessions (2026-10-08), where Codex's Auto list
// matches about 130, mostly python -c, rm -rf, git fetch and GitHub reads.
//
// Containers are in, but only what acts through the daemon (dshContainerChange): a docker pull or
// run goes through /var/run/docker.sock and writes no file, so Default's and Don't Ask's read-only
// sandbox let it run unasked (acceptance test 35G1i087, 2026-12-17). Reads — ps, images, inspect,
// logs — still run unasked, and Auto, which runs test stacks, still allows each without a card.
var dshToolGateRules = []dshToolGateRule{
	{"a push", dshCommandAt + `git(?:\s+(?:-C|-c)\s+[^\s;|&]+|\s+--?[a-z][a-z-]*(?:=[^\s;|&]*)?)*\s+push` + dshWordEnd},
	{"a remote shell or copy", dshCommandAt + `(?:(?:ssh|sftp)\s+[^\s;|&]|(?:scp|rsync)\s[^;|&\n]*[^\s;|&:'"]+:(?:[^/]|/[^/]|$))`},
	{"an HTTP write", dshCommandAt + `(?:curl|wget)\s(?:[^;|&\n]*\s)?(?:-X\s*['"]?(?:POST|PUT|PATCH|DELETE|post|put|patch|delete)|--request[\s=]['"]?(?:POST|PUT|PATCH|DELETE|post|put|patch|delete)|(?:-d|-F|-T|--data|--data-[a-z]+|--form|--form-string|--upload-file|--json|--post-data|--post-file|--method)(?:[\s=]|$))`},
	{"a GitHub change", dshCommandAt + `gh\s+(?:pr\s+(?:create|merge|close|comment|edit|review|ready|reopen)|release\s+(?:create|delete|upload|edit)|repo\s+(?:create|delete|edit|fork|rename|archive)|issue\s+(?:create|close|comment|edit|delete|transfer|reopen)|workflow\s+(?:run|enable|disable)|run\s+(?:rerun|cancel|delete)|secret\s+(?:set|delete)|variable\s+(?:set|delete)|api\s(?:[^;|&\n]*\s)?(?:-X\s*['"]?(?:POST|PUT|PATCH|DELETE)|--method[\s=]['"]?(?:POST|PUT|PATCH|DELETE)|-[fF]\s|--field|--raw-field|--input))`},
	{"a cluster or cloud change", dshCommandAt + `(?:kubectl\s(?:[^;|&\n]*\s)?(?:apply|create|delete|edit|patch|replace|scale|rollout|set|drain|cordon|uncordon|annotate|label|taint|exec|cp)|helm\s(?:[^;|&\n]*\s)?(?:install|upgrade|uninstall|rollback|delete)|terraform\s(?:[^;|&\n]*\s)?(?:apply|destroy|import)|pulumi\s(?:[^;|&\n]*\s)?(?:up|destroy)|aws\s(?:[^;|&\n]*\s)?(?:s3\s+(?:cp|mv|rm|sync|rb|mb)|[a-z0-9-]+\s+(?:put|delete|create|update|terminate|run|start|stop|reboot|modify|attach|detach|invoke|publish|send)-[a-z0-9-]+)|gcloud\s[^;|&\n]*\s(?:create|delete|deploy|update)|az\s[^;|&\n]*\s(?:create|delete|update|start|stop|restart))` + dshWordEnd},
	{"a service change", dshCommandAt + `(?:systemctl\s(?:[^;|&\n]*\s)?(?:start|stop|restart|reload|enable|disable|mask|unmask|kill|isolate|daemon-reload)|service\s+[^\s;|&]+\s+(?:start|stop|restart|reload)|launchctl\s+(?:load|unload|start|stop|kickstart|bootout|bootstrap))` + dshWordEnd},
	{"a privilege change", dshCommandAt + `(?:sudo|doas|su|pkexec)` + dshWordEnd},
	{"a power change", dshCommandAt + `(?:shutdown|reboot|poweroff|halt)` + dshWordEnd},
	{"a publish", dshCommandAt + `(?:(?:npm|pnpm|yarn|cargo|gem)\s+publish|twine\s+upload|(?:docker|podman)\s+push)` + dshWordEnd},
	{"a container command", dshCommandAt + dshContainerChange + dshWordEnd},
}

// dshContainerChange is a docker, podman or nerdctl command that has the daemon (or the registry)
// act — runs, pulls, builds, starts, stops or removes something — after any global options such as
// -H host or --context x, and the same verbs of docker-compose and podman-compose.
const dshContainerChange = `(?:(?:docker|podman|nerdctl)(?:\s+--?[a-zA-Z][a-zA-Z-]*(?:[\s=][^\s;|&-][^\s;|&]*)?)*\s+` +
	`(?:(?:run|pull|exec|build|create|start|stop|restart|kill|rm|rmi|pause|unpause|cp|commit|load|import|tag|update|rename|attach)` +
	`|(?:container|image|network|volume|system|builder|buildx)\s+(?:[^;|&\n]*\s)?(?:run|create|start|stop|restart|kill|rm|prune|pull|push|exec|build|bake|load|import|connect|disconnect|tag|commit|cp|update|rename|pause|unpause|attach)` +
	`|compose\s+(?:[^;|&\n]*\s)?` + dshComposeChange + `)` +
	`|(?:docker|podman)-compose\s+(?:[^;|&\n]*\s)?` + dshComposeChange + `)`

const dshComposeChange = `(?:up|down|run|exec|build|pull|push|create|start|stop|restart|kill|rm|pause|unpause|cp|scale|watch)`

const (
	// Where a program is run, not merely named: the start of a command, after a separator or an
	// opening bracket, past the words that only run another program (sudo, env, timeout N, A=b,
	// then, do). So `grep shutdown log` and `echo "ssh mux"` match nothing.
	dshCommandAt = `(?:^|[;|&({\n\x60])\s*(?:(?:sudo|doas|env|nohup|time|exec|then|do|else|elif|!|timeout\s+[^\s;|&]+|[A-Za-z_][A-Za-z0-9_]*=(?:'[^']*'|"[^"]*"|[^\s;|&]*))\s+)*`
	dshWordEnd   = `(?:$|[\s;|&)}\x60])`
)

var dshToolGatePatterns = func() []*regexp.Regexp {
	compiled := make([]*regexp.Regexp, len(dshToolGateRules))
	for i, rule := range dshToolGateRules {
		compiled[i] = regexp.MustCompile(rule.Pattern)
	}
	return compiled
}()

// dshToolGateMatch names the rule a shell command meets, or "" — what the gate plugin computes in
// the session, so the runner and the plugin read a command the same way.
func dshToolGateMatch(command string) string {
	text, ok := dshStripQuotedHeredocs(command)
	if !ok {
		text = command
	}
	for _, match := range slices.Backward(dshGitMessage.FindAllStringSubmatchIndex(text, -1)) {
		text = text[:match[2]] + "''" + text[match[3]:]
	}
	for i, pattern := range dshToolGatePatterns {
		if pattern.MatchString(text) {
			return dshToolGateRules[i].Name
		}
	}
	return ""
}

var (
	// Legacy matcher for the sandboxed Cursor and DSH plugin gates.
	dshHeredoc = regexp.MustCompile(`<<-?[ \t]*['"]?([A-Za-z_][A-Za-z0-9_]*)['"]?`)
	// A program that would run a here-document as code rather than read it as text.
	dshHeredocInterpreter = regexp.MustCompile(`(?:^|[\s;|&(])(?:bash|sh|zsh|dash|ksh|eval|python[0-9.]*|node|perl|ruby|php)(?:\s[^;|&]*)?$`)
	// A message git commit, merge or tag is given with -m, quoted so that nothing in it runs:
	// single quotes, or double quotes with no $ and no backquote. It is text, such as "A / B".
	dshGitMessage = regexp.MustCompile(`\bgit\b[^;|&\n]*?\s(?:commit|merge|tag)\b[^;|&\n]*?\s(?:-m|--message)(?:=|\s+)('[^']*'|"(?:[^"\\$` + "`" + `]|\\.)*")`)

	// Overridable in tests so Orbit CLI checks work independently of the test binary's own path.
	dshOrbitCLIExecutable = orbitCLIExecutable
)

// dshWritableRoots is what a workspace-write dsh session may write: its workspace, the platform
// temp areas the engine's own sandbox grants (@deepseek-ai/dsh-sandbox's writableRoots — the
// workspace root, /tmp and os.tmpdir()), and the runner-owned shared toolchain cache
// (runnerCacheRoot) every session's Go and npm caches live in.
//
// The root is the same one Codex's sandbox policy grants (codexRuntimeWorkspaceRoots), and a
// session's own sandbox grants it too: dsh builds its grants from the workspace root and the temp
// areas alone, so the session overlay adds the root to that profile itself
// (dshSandboxCacheRootPlugin). Listing it here is what judges an escalation in Auto — a command
// writing a cache the runner owns stays routine rather than filing a card, which is how a session
// whose dsh process still runs under the grants of an older launch reaches its cache (the owner's
// sign-off on that boundary).
func dshWritableRoots(workspace string) []string {
	if runtime.GOOS == "windows" {
		// No /tmp there: "/tmp" would name \tmp on the current drive, a directory nobody gave the session.
		return []string{workspace, os.TempDir(), runnerCacheRoot()}
	}
	return []string{workspace, "/tmp", os.TempDir(), runnerCacheRoot()}
}

// dshCommandStaysInWorkspace parses a shell command line conservatively (tracking subshells, `cd`,
// command substitutions, redirections, and safe static-quoted prose/regex/commit-message literals)
// and requires every path-like token to stay inside dshWritableRoots + extraRoots. Unparseable syntax,
// unmatched quotes/parens, unknown variables, or ambiguous flags fail closed.
func dshCommandStaysInWorkspace(command, cwd, workspace string, extraRoots ...string) bool {
	text, ok := dshStripQuotedHeredocs(command)
	if !ok {
		return false
	}
	roots := append(dshWritableRoots(workspace), nonEmptyStrings(extraRoots...)...)
	if !filepath.IsAbs(cwd) || !codexPathWithinRoots(cwd, roots) || !dshPathResolvesWithinRoots(cwd, roots) {
		return false
	}
	st := &dshScanState{command: command}
	return dshCommandStaysInWorkspaceFromCwds(text, []string{filepath.Clean(cwd)}, roots, true, st) && !st.wroteAndRan() &&
		!st.wroteIntoGitDir()
}

const dshMaxTrackedCwds = 8

type dshShellFrame struct {
	active        []string
	chainEntry    []string
	compoundDepth int
	loopDepth     int
	prevOp        string
}

func dshCommandStaysInWorkspaceFromCwds(text string, initialCwds, roots []string, topLevel bool, st *dshScanState) bool {
	items, ok := dshParseShellItems(text)
	if !ok {
		return false
	}
	initCopy := append([]string(nil), initialCwds...)
	stack := []dshShellFrame{{
		active:     initCopy,
		chainEntry: append([]string(nil), initCopy...),
	}}
	for _, item := range items {
		switch item.kind {
		case dshItemParenOpen:
			top := stack[len(stack)-1]
			activeCopy := append([]string(nil), top.active...)
			stack = append(stack, dshShellFrame{
				active:     activeCopy,
				chainEntry: append([]string(nil), activeCopy...),
			})
		case dshItemParenClose:
			if len(stack) <= 1 {
				return false
			}
			stack = stack[:len(stack)-1]
		case dshItemOp:
			frame := &stack[len(stack)-1]
			if !dshAdvanceCwds(frame, false, nil, item.opAfter) {
				return false
			}
			frame.prevOp = item.opAfter
		case dshItemSegment:
			frame := &stack[len(stack)-1]
			if !dshProcessSegment(item, frame, roots, topLevel && len(stack) == 1, st) {
				return false
			}
			frame.prevOp = item.opAfter
		}
	}
	return len(stack) == 1
}

type dshShellToken struct {
	raw              string
	value            string
	patternFile      string
	staticQuoted     bool
	substBodies      []string
	isRedirect       bool
	isFileRedirect   bool
	isRedirectTarget bool
	// hasGlob: the word has an unquoted *, ? or [, so the shell may replace it with the names it matches.
	hasGlob bool
}

type dshShellItemKind int

const (
	dshItemSegment dshShellItemKind = iota
	dshItemParenOpen
	dshItemParenClose
	dshItemOp
)

type dshShellItem struct {
	kind    dshShellItemKind
	tokens  []dshShellToken
	opAfter string
}

func dshIsLineContinuation(text string, i int) int {
	if runtime.GOOS == "windows" || i >= len(text) || text[i] != '\\' {
		return 0
	}
	if i+1 < len(text) && text[i+1] == '\n' {
		return 2
	}
	if i+2 < len(text) && text[i+1] == '\r' && text[i+2] == '\n' {
		return 3
	}
	return 0
}

func dshIsShellDelimiter(b byte) bool {
	switch b {
	case ' ', '\t', '\r', '\n', ';', '&', '|', '(', ')', '<', '>':
		return true
	}
	return false
}

func dshScanBacktick(text string, start int) (int, string, bool) {
	for i := start + 1; i < len(text); i++ {
		if text[i] == '\\' {
			// Backtick backslash escaping rules differ by nesting/quoting; fail closed.
			return 0, "", false
		}
		if text[i] == '`' {
			return i + 1, text[start+1 : i], true
		}
	}
	return 0, "", false
}

func dshScanCommandSubst(text string, start int) (int, string, bool) {
	depth := 1
	var quote byte
	for i := start + 2; i < len(text); {
		if quote != '\'' {
			if skip := dshIsLineContinuation(text, i); skip > 0 {
				i += skip
				continue
			}
		}
		c := text[i]
		switch quote {
		case '\'':
			if c == '\'' {
				quote = 0
			}
			i++
		case '"':
			if runtime.GOOS != "windows" && c == '\\' && i+1 < len(text) {
				i += 2
				continue
			}
			switch c {
			case '"':
				quote = 0
				i++
			case '$':
				if i+1 < len(text) && text[i+1] == '(' {
					end, _, ok := dshScanCommandSubst(text, i)
					if !ok {
						return 0, "", false
					}
					i = end
					continue
				}
				i++
			case '`':
				end, _, ok := dshScanBacktick(text, i)
				if !ok {
					return 0, "", false
				}
				i = end
			default:
				i++
			}
		default:
			if runtime.GOOS != "windows" && c == '\\' {
				if i+1 >= len(text) {
					return 0, "", false
				}
				i += 2
				continue
			}
			switch c {
			case '\'', '"':
				quote = c
				i++
			case '$':
				if i+1 < len(text) && text[i+1] == '(' {
					end, _, ok := dshScanCommandSubst(text, i)
					if !ok {
						return 0, "", false
					}
					i = end
					continue
				}
				i++
			case '`':
				end, _, ok := dshScanBacktick(text, i)
				if !ok {
					return 0, "", false
				}
				i = end
			case '(':
				depth++
				i++
			case ')':
				depth--
				if depth == 0 {
					return i + 1, text[start+2 : i], true
				}
				i++
			default:
				i++
			}
		}
	}
	return 0, "", false
}

func dshParseShellItems(text string) ([]dshShellItem, bool) {
	items := []dshShellItem{}
	curTokens := []dshShellToken{}
	var rawBuf, valBuf strings.Builder
	var substBodies []string
	inWord := false
	hasUnquoted := false
	hasQuoted := false
	hasDynamic := false
	hasGlob := false
	nextIsRedirectTarget := false

	allDigits := func(s string) bool {
		if s == "" {
			return false
		}
		for i := 0; i < len(s); i++ {
			if s[i] < '0' || s[i] > '9' {
				return false
			}
		}
		return true
	}
	flushWord := func() {
		if !inWord {
			return
		}
		curTokens = append(curTokens, dshShellToken{
			raw:              rawBuf.String(),
			value:            valBuf.String(),
			staticQuoted:     hasQuoted && !hasUnquoted && !hasDynamic,
			substBodies:      substBodies,
			isRedirectTarget: nextIsRedirectTarget,
			hasGlob:          hasGlob,
		})
		rawBuf.Reset()
		valBuf.Reset()
		substBodies = nil
		inWord = false
		hasUnquoted = false
		hasQuoted = false
		hasDynamic = false
		hasGlob = false
		nextIsRedirectTarget = false
	}
	emitSegment := func(op string) {
		if len(curTokens) > 0 {
			items = append(items, dshShellItem{kind: dshItemSegment, tokens: curTokens, opAfter: op})
			curTokens = nil
		} else if op != "" && op != "(" && op != ")" {
			items = append(items, dshShellItem{kind: dshItemOp, opAfter: op})
		}
	}

	n := len(text)
	for i := 0; i < n; {
		if skip := dshIsLineContinuation(text, i); skip > 0 {
			i += skip
			continue
		}
		c := text[i]
		if c == '#' && !inWord {
			for i < n && text[i] != '\n' {
				i++
			}
			continue
		}
		if c == ' ' || c == '\t' || c == '\r' {
			flushWord()
			i++
			continue
		}
		if c == ';' || c == '\n' || c == '|' || (c == '&' && !(i+1 < n && text[i+1] == '>')) {
			flushWord()
			if nextIsRedirectTarget {
				return nil, false
			}
			op := string(c)
			if (c == '|' || c == '&') && i+1 < n && text[i+1] == c {
				op = text[i : i+2]
				i += 2
			} else {
				i++
			}
			emitSegment(op)
			continue
		}
		if c == '(' {
			// A ( against a word is not a subshell: a function definition (which can stand in for any command
			// name, cd included), an array, or a zsh glob qualifier or extended glob, either of which can run code.
			if inWord {
				return nil, false
			}
			flushWord()
			if nextIsRedirectTarget {
				return nil, false
			}
			emitSegment("(")
			items = append(items, dshShellItem{kind: dshItemParenOpen})
			i++
			continue
		}
		if c == ')' {
			flushWord()
			if nextIsRedirectTarget {
				return nil, false
			}
			emitSegment(")")
			items = append(items, dshShellItem{kind: dshItemParenClose})
			i++
			continue
		}
		if c == '<' || c == '>' || (c == '&' && i+1 < n && text[i+1] == '>') {
			if nextIsRedirectTarget {
				return nil, false
			}
			fdPrefix := ""
			if inWord && !hasQuoted && !hasDynamic && allDigits(rawBuf.String()) {
				fdPrefix = rawBuf.String()
				rawBuf.Reset()
				valBuf.Reset()
				inWord = false
				hasUnquoted = false
			} else {
				flushWord()
			}
			start := i
			fileRedir := true
			needTarget := true
			switch {
			case c == '&' && i+2 < n && text[i+1] == '>' && text[i+2] == '>':
				i += 3
			case c == '&':
				i += 2
			case c == '<' && i+2 < n && text[i+1] == '<' && (text[i+2] == '-' || text[i+2] == '<'):
				fileRedir = false
				i += 3
			case c == '<' && i+1 < n && (text[i+1] == '<' || text[i+1] == '>'):
				if text[i+1] == '<' {
					fileRedir = false
				}
				i += 2
			case c == '<' && i+1 < n && text[i+1] == '&':
				j := i + 2
				for j < n && ((text[j] >= '0' && text[j] <= '9') || text[j] == '-') {
					j++
				}
				if j > i+2 && (j == n || dshIsShellDelimiter(text[j])) {
					fileRedir = false
					needTarget = false
					i = j
				} else {
					i += 2
				}
			case c == '>' && i+1 < n && (text[i+1] == '>' || text[i+1] == '|'):
				i += 2
			case c == '>' && i+1 < n && text[i+1] == '&':
				j := i + 2
				for j < n && ((text[j] >= '0' && text[j] <= '9') || text[j] == '-') {
					j++
				}
				if j > i+2 && (j == n || dshIsShellDelimiter(text[j])) {
					fileRedir = false
					needTarget = false
					i = j
				} else {
					i += 2
				}
			default:
				i++
			}
			op := fdPrefix + text[start:i]
			curTokens = append(curTokens, dshShellToken{
				raw:            op,
				value:          op,
				isRedirect:     true,
				isFileRedirect: fileRedir,
			})
			nextIsRedirectTarget = needTarget
			continue
		}

		// Read a shell word token (possibly mixing quoted and unquoted segments).
		braceDepth, braceStart := 0, 0
		unquotedDollar := -1
		inWord = true
		for i < n {
			if skip := dshIsLineContinuation(text, i); skip > 0 {
				i += skip
				continue
			}
			ch := text[i]
			if dshIsShellDelimiter(ch) {
				break
			}
			if ch == '$' && i+1 < n && (text[i+1] == '\'' || text[i+1] == '"') {
				return nil, false
			}
			if ch == '\'' {
				hasQuoted = true
				rawBuf.WriteByte('\'')
				i++
				closed := false
				for i < n {
					if text[i] == '\'' {
						rawBuf.WriteByte('\'')
						i++
						closed = true
						break
					}
					rawBuf.WriteByte(text[i])
					valBuf.WriteByte(text[i])
					i++
				}
				if !closed {
					return nil, false
				}
				continue
			}
			if ch == '"' {
				hasQuoted = true
				rawBuf.WriteByte('"')
				i++
				closed := false
				for i < n {
					if skip := dshIsLineContinuation(text, i); skip > 0 {
						i += skip
						continue
					}
					dc := text[i]
					if dc == '"' {
						rawBuf.WriteByte('"')
						i++
						closed = true
						break
					}
					if runtime.GOOS != "windows" && dc == '\\' && i+1 < n {
						next := text[i+1]
						rawBuf.WriteByte('\\')
						rawBuf.WriteByte(next)
						if next == '"' || next == '\\' || next == '$' || next == '`' {
							valBuf.WriteByte(next)
						} else {
							valBuf.WriteByte('\\')
							valBuf.WriteByte(next)
						}
						i += 2
						continue
					}
					if dc == '$' {
						hasDynamic = true
						if i+1 < n && text[i+1] == '(' {
							end, inner, ok := dshScanCommandSubst(text, i)
							if !ok {
								return nil, false
							}
							rawBuf.WriteString(text[i:end])
							valBuf.WriteString(text[i:end])
							substBodies = append(substBodies, inner)
							i = end
							continue
						}
					}
					if dc == '`' {
						hasDynamic = true
						end, inner, ok := dshScanBacktick(text, i)
						if !ok {
							return nil, false
						}
						rawBuf.WriteString(text[i:end])
						valBuf.WriteString(text[i:end])
						substBodies = append(substBodies, inner)
						i = end
						continue
					}
					rawBuf.WriteByte(dc)
					valBuf.WriteByte(dc)
					i++
				}
				if !closed {
					return nil, false
				}
				continue
			}
			if strings.HasPrefix(text[i:], "${PWD}") {
				rawBuf.WriteString("${PWD}")
				valBuf.WriteString("${PWD}")
				hasUnquoted = true
				i += len("${PWD}")
				continue
			}
			hasUnquoted = true
			// Brace lists and ranges can assemble paths that are absent from the
			// literal word. Require approval instead of expanding their branches.
			switch ch {
			case '{':
				if braceDepth == 0 {
					braceStart = valBuf.Len()
				}
				braceDepth++
			case '}':
				if braceDepth > 0 {
					body := valBuf.String()[braceStart:]
					if strings.Contains(body, ",") || strings.Contains(body, "..") {
						return nil, false
					}
					braceDepth--
				}
			}
			if runtime.GOOS != "windows" && ch == '\\' {
				if i+1 >= n {
					return nil, false
				}
				rawBuf.WriteByte('\\')
				rawBuf.WriteByte(text[i+1])
				valBuf.WriteByte(text[i+1])
				i += 2
				continue
			}
			if ch == '$' && i+1 < n && text[i+1] == '(' {
				hasDynamic = true
				end, inner, ok := dshScanCommandSubst(text, i)
				if !ok {
					return nil, false
				}
				rawBuf.WriteString(text[i:end])
				valBuf.WriteString(text[i:end])
				substBodies = append(substBodies, inner)
				i = end
				continue
			}
			if ch == '`' {
				hasDynamic = true
				end, inner, ok := dshScanBacktick(text, i)
				if !ok {
					return nil, false
				}
				rawBuf.WriteString(text[i:end])
				valBuf.WriteString(text[i:end])
				substBodies = append(substBodies, inner)
				i = end
				continue
			}
			rawBuf.WriteByte(ch)
			valBuf.WriteByte(ch)
			if ch == '*' || ch == '?' || ch == '[' {
				hasGlob = true
			}
			// Check after removing line continuations, while quote context is
			// still available. Splitting can introduce new path arguments.
			if ch == '$' {
				unquotedDollar = rawBuf.Len() - 1
			} else if unquotedDollar >= 0 {
				switch rawBuf.String()[unquotedDollar:] {
				case "${", "$IFS":
					return nil, false
				}
			}
			i++
		}
	}
	flushWord()
	if nextIsRedirectTarget {
		return nil, false
	}
	emitSegment("")
	return items, true
}

func dshProcessSegment(seg dshShellItem, frame *dshShellFrame, roots []string, topLevel bool, st *dshScanState) bool {
	tokens := seg.tokens
	hasFileRedir := false
	hasInputRedir := false
	nonRedir := make([]int, 0, len(tokens))
	for i, tok := range tokens {
		if tok.isRedirect {
			if tok.isFileRedirect {
				hasFileRedir = true
			}
			if strings.Contains(tok.raw, "<") {
				hasInputRedir = true
			}
			continue
		}
		if !tok.isRedirectTarget {
			nonRedir = append(nonRedir, i)
		}
	}

	// Track compound control-flow nesting within this frame so untaken conditional
	// branches never drop pre-branch cwds from active tracking.
	if len(nonRedir) > 0 {
		switch tokens[nonRedir[0]].value {
		case "fi", "esac", "}":
			if frame.compoundDepth > 0 {
				frame.compoundDepth--
			}
		case "done":
			if frame.loopDepth > 0 {
				frame.loopDepth--
			}
			if frame.compoundDepth > 0 {
				frame.compoundDepth--
			}
		}
	}

	// Past the assignments, keywords and the programs that only start the next word (env, nice, xargs, …), to the
	// program the segment runs. Only builtin and command leave a cd that follows the shell's own.
	pos := 0
	stdinArgs, startsProgram := false, false
	var assignments []string
	for pos < len(nonRedir) {
		w := tokens[nonRedir[pos]].value
		if codexShellEnvAssignment(w) {
			if dshRoutineEnvOverride(w) {
				return false
			}
			assignments = append(assignments, w)
			pos++
			continue
		}
		switch w {
		case "if", "case", "{":
			frame.compoundDepth++
			pos++
			continue
		case "for", "while", "until":
			frame.compoundDepth++
			frame.loopDepth++
			pos++
			continue
		case "then", "elif", "else", "do", "!":
			pos++
			continue
		}
		next, xargs, wrapper, ok := dshWrapperStep(tokens, nonRedir, pos)
		if !ok {
			return false
		}
		if !wrapper {
			break
		}
		if ident := dshProgramIdentity(w); ident != "builtin" && ident != "command" {
			startsProgram = true
		}
		pos, stdinArgs = next, stdinArgs || xargs
	}

	cmdTokenIdx := -1
	prog := ""
	if pos < len(nonRedir) {
		cmdTokenIdx = nonRedir[pos]
		prog = dshProgramIdentity(tokens[cmdTokenIdx].value)
	}

	if prog == "eval" || prog == "pushd" || prog == "popd" {
		return false
	}
	if (prog == "make" || prog == "gmake") && slices.ContainsFunc(assignments, dshAssignmentHoldsCommand) {
		return false
	}

	// Determine conservatively safe non-redirect argument indices to skip path scanning for.
	skipIdx := map[int]bool{}
	if cmdTokenIdx >= 0 {
		switch prog {
		case "git":
			if !dshMarkGitSkippedTokens(tokens, nonRedir, pos, skipIdx) {
				return false
			}
		case "echo", "printf":
			args := nonRedir[pos+1:]
			if prog == "printf" && len(args) > 0 && strings.HasPrefix(tokens[args[0]].value, "-v") {
				return false
			}
			if topLevel && frame.compoundDepth == 0 && !hasFileRedir && seg.opAfter != "|" {
				for _, idx := range args {
					tok := tokens[idx]
					if tok.staticQuoted || (prog == "echo" && len(tok.substBodies) == 0 && dshDoubleQuotedWord.MatchString(tok.raw)) {
						skipIdx[idx] = true
					}
				}
			}
		case "sed":
			if !dshReadOnlySed(tokens, nonRedir[pos+1:]) {
				return false
			}
		case "grep", "egrep", "fgrep", "rg":
			if !dshMarkGrepSkippedTokens(tokens, nonRedir[pos+1:], prog == "rg", false, skipIdx) {
				return false
			}
		}
		if dshIsOrbitCLIExecutable(tokens[cmdTokenIdx].value) {
			argVals := make([]string, 0, len(nonRedir)-pos-1)
			for _, idx := range nonRedir[pos+1:] {
				argVals = append(argVals, tokens[idx].value)
			}
			if dshIsCataloguedOrbitCLICommand(argVals) {
				skipIdx[cmdTokenIdx] = true
			}
		}
	}

	for i, tok := range tokens {
		if tok.isRedirect || skipIdx[i] {
			continue
		}
		for _, body := range tok.substBodies {
			if !dshCommandStaysInWorkspaceFromCwds(body, frame.active, roots, false, st) {
				return false
			}
		}
		for _, c := range frame.active {
			if !dshTokenStaysInRootsFrom(tok, c, roots) || tok.hasGlob && !dshGlobStaysInRoots(tok.value, c, roots) {
				return false
			}
		}
	}

	// The files the segment's redirections write, for a script it or a later segment runs.
	values := make([]string, 0, len(tokens))
	for i, tok := range tokens {
		values = append(values, tok.value)
		if tok.isRedirect && tok.isFileRedirect && strings.Contains(tok.raw, ">") && i+1 < len(tokens) && tokens[i+1].isRedirectTarget {
			for _, path := range dshPathsFrom(tokens[i+1].value, frame.active) {
				st.wrote(path)
			}
		}
	}
	// Codex's high-impact rules once more, on the words as the shell hands them over: `.e''nv` names .env and
	// `r''m -rf` is rm -rf. curl is judged by its own rule below, which reads the whole line's loopback probe.
	if prog != "curl" && codexAutoCommandNeedsApprovalWithInline(strings.Join(values, " "), nil, false) {
		return false
	}
	if cmdTokenIdx >= 0 && !st.routineProgram(tokens, nonRedir[pos:], frame.active, roots, stdinArgs) {
		return false
	}

	// Fail closed on shells reading stdin from a pipe/redirection; their `-c` scripts are read by routineProgram.
	if dshIsPosixShellName(prog) && cmdTokenIdx >= 0 && (frame.prevOp == "|" || hasInputRedir) {
		return false
	}

	// For git -C<attached>, also verify attached path directly against active cwds.
	if prog == "git" && cmdTokenIdx >= 0 {
		if !dshValidateAttachedGitC(tokens, nonRedir[pos+1:], frame.active, roots) {
			return false
		}
	}

	// Update working-directory tracking for `cd` and statement operators.
	if prog == "cd" && cmdTokenIdx >= 0 {
		// Only the builtin changes the shell's directory: /usr/bin/cd, CD on a case-insensitive disk, or a cd that
		// env, nohup or xargs start runs in a process of its own and leaves the directory as it was.
		if tokens[cmdTokenIdx].value != "cd" || startsProgram {
			return false
		}
		target, ok := dshCdTarget(tokens, nonRedir[pos+1:])
		if !ok {
			return false
		}
		if frame.loopDepth > 0 && (!filepath.IsAbs(target) || strings.Contains(target, "$PWD") || strings.Contains(target, "${PWD}")) {
			return false
		}
		newCwds := make([]string, 0, len(frame.active))
		for _, c := range frame.active {
			expanded := strings.NewReplacer("${PWD}", c, "$PWD", c).Replace(target)
			resolved, ok := codexResolvePathFrom(expanded, c)
			if !ok || !codexPathWithinRoots(resolved, roots) {
				return false
			}
			if !slices.Contains(newCwds, resolved) {
				newCwds = append(newCwds, resolved)
			}
		}
		return dshAdvanceCwds(frame, true, newCwds, seg.opAfter)
	}
	return dshAdvanceCwds(frame, false, nil, seg.opAfter)
}

func dshAdvanceCwds(frame *dshShellFrame, isCd bool, newCwds []string, opAfter string) bool {
	if isCd {
		switch opAfter {
		case "&&":
			if frame.compoundDepth == 0 {
				frame.active = newCwds
			} else {
				frame.active = dshUnionCwds(frame.active, newCwds)
			}
		case "|", ")":
			// Pipeline stages run in subshells (outer cwd unchanged), and `)` pops immediately.
		case "||":
			frame.active = dshUnionCwds(frame.chainEntry, frame.active)
		default:
			combined := dshUnionCwds(frame.chainEntry, newCwds)
			frame.active = combined
			frame.chainEntry = combined
		}
	} else {
		switch opAfter {
		case "&&", "|", ")":
		case "||":
			frame.active = dshUnionCwds(frame.chainEntry, frame.active)
		default:
			combined := dshUnionCwds(frame.chainEntry, frame.active)
			frame.active = combined
			frame.chainEntry = combined
		}
	}
	return len(frame.active) > 0 && len(frame.active) <= dshMaxTrackedCwds && len(frame.chainEntry) <= dshMaxTrackedCwds
}

func dshUnionCwds(a, b []string) []string {
	out := make([]string, 0, len(a)+len(b))
	for _, s := range a {
		if !slices.Contains(out, s) {
			out = append(out, s)
		}
	}
	for _, s := range b {
		if !slices.Contains(out, s) {
			out = append(out, s)
		}
	}
	return out
}

func dshCdTarget(tokens []dshShellToken, argIndices []int) (string, bool) {
	var args []string
	afterDashDash := false
	for _, idx := range argIndices {
		w := tokens[idx].value
		if !afterDashDash {
			if w == "--" {
				afterDashDash = true
				continue
			}
			// -P resolves links before .., which the tracking does not model.
			if w == "-L" || w == "-e" || w == "-@" {
				continue
			}
			if strings.HasPrefix(w, "-") {
				// Reject `cd -` and unknown flags.
				return "", false
			}
		}
		args = append(args, w)
	}
	if len(args) != 1 {
		return "", false
	}
	return args[0], true
}

func dshValidateAttachedGitC(tokens []dshShellToken, argIndices []int, cwds, roots []string) bool {
	for i := 0; i < len(argIndices); i++ {
		w := tokens[argIndices[i]].value
		if w == "--" {
			break
		}
		if _, needsNext, matched := codexGitPathOption(w); matched {
			if needsNext {
				i++
				continue
			}
			if strings.HasPrefix(w, "-C") && len(w) > 2 {
				path := w[2:]
				for _, c := range cwds {
					if !codexPathWithinRootsFrom(path, c, roots) || !dshWordResolvesWithinRoots(path, c, roots) {
						return false
					}
				}
			}
			continue
		}
		if !strings.HasPrefix(w, "-") {
			break
		}
		if codexGitTakesValueGlobalOption(w) {
			i++
		}
	}
	return true
}

var dshPWDExpansion = regexp.MustCompile(`\$PWD\b|\$\{PWD\}`)

func dshTokenStaysInRootsFrom(tok dshShellToken, cwd string, roots []string) bool {
	expandPWD := func(s string) string {
		return dshPWDExpansion.ReplaceAllStringFunc(s, func(string) string { return cwd })
	}
	if tok.patternFile != "" && !codexPathWithinRootsFrom(expandPWD(tok.patternFile), cwd, roots) {
		return false
	}
	raw, value := tok.raw, tok.value
	if !tok.staticQuoted {
		raw, value = expandPWD(raw), expandPWD(value)
		if dshVariableExpansion.MatchString(raw) || dshVariableExpansion.MatchString(value) {
			return false
		}
	}
	if !dshSubwordsStayInRoots(raw, cwd, roots) {
		return false
	}
	if runtime.GOOS != "windows" && tok.value != tok.raw {
		if !dshSubwordsStayInRoots(value, cwd, roots) {
			return false
		}
	}
	return true
}

var (
	dshVariableExpansion = regexp.MustCompile(`\$[A-Za-z0-9_{$@*#?!-]`)
	dshDoubleQuotedWord  = regexp.MustCompile(`^"(?:[^"\\]|\\.)*"$`)
	dshNetworkURL        = regexp.MustCompile(`(?i)^(https?|wss?|git|ssh)://`)
)

func dshSubwordsStayInRoots(text, cwd string, roots []string) bool {
	for _, word := range strings.FieldsFunc(text, func(r rune) bool { return strings.ContainsRune(" \t\r\n;|&<>()'\"`=", r) }) {
		switch {
		case strings.HasPrefix(word, "~"),
			runtime.GOOS == "windows" && strings.Count(word, "%") >= 2: // %USERPROFILE%\x
			return false
		case strings.HasPrefix(word, "-") && !strings.HasPrefix(word, "--"):
			idx := strings.IndexAny(word, `/\`)
			if dots := strings.Index(word, ".."); dots > 0 && (idx < 0 || dots < idx) {
				idx = dots
			}
			if idx > 0 {
				path := word[idx:]
				if (runtime.GOOS != "windows" && strings.HasPrefix(path, `\`)) || !codexPathWithinRootsFrom(path, cwd, roots) {
					return false
				}
			}
		case dshWindowsPathWord(word):
			// C:\x, C:/x, \\server\share: a Windows path, which only a Windows runner can place, and only a whole
			// one (C:x and \x name a directory that depends on the drive's own current one).
			if runtime.GOOS != "windows" || !filepath.IsAbs(word) || !codexPathWithinRoots(word, roots) {
				return false
			}
		case strings.HasPrefix(word, "/"):
			path := filepath.Clean(word)
			if path == "/dev/null" || path == "/dev/stdout" || path == "/dev/stderr" || path == "/dev/stdin" ||
				strings.HasPrefix(path, "/dev/fd/") || codexPathWithinRoots(path, roots) {
				continue
			}
			return false
		case strings.Contains(word, "://"):
			// A local URI such as file:///etc/passwd cannot be validated
			// as a relative path just because it starts with a scheme.
			if !dshNetworkURL.MatchString(word) {
				return false
			}
			if strings.Contains(word, "..") && !codexPathWithinRootsFrom(word, cwd, roots) {
				return false
			}
		case word == ".." || strings.HasPrefix(word, "../") || strings.Contains(word, "/../") || strings.HasSuffix(word, "/..") ||
			strings.HasPrefix(word, `..\`) || strings.Contains(word, `\..\`) || strings.HasSuffix(word, `\..`):
			if !codexPathWithinRoots(filepath.Join(cwd, word), roots) {
				return false
			}
		}
		// Inside as written, and still inside once the links on its existing part are followed: with up a link to
		// the workspace's parent, up/x is outside.
		if strings.HasPrefix(word, "-") && !strings.HasPrefix(word, "--") && len(word) > 2 {
			word = word[2:] // the value a short option carries, as in -oup
		}
		if !dshWordResolvesWithinRoots(word, cwd, roots) {
			return false
		}
	}
	return true
}

func dshMarkGitSkippedTokens(tokens []dshShellToken, nonRedir []int, pos int, skipIdx map[int]bool) bool {
	sub := ""
	subPos := -1
	for i := pos + 1; i < len(nonRedir); i++ {
		w := tokens[nonRedir[i]].value
		if w == "--" {
			return true
		}
		if _, needsNext, matched := codexGitPathOption(w); matched {
			if needsNext {
				i++
			}
			continue
		}
		if !strings.HasPrefix(w, "-") {
			sub = w
			subPos = i
			break
		}
		switch {
		case codexGitTakesValueGlobalOption(w):
			i++
		case (strings.HasPrefix(w, "-c") && len(w) > 2) || strings.Contains(w, "=") || codexGitBooleanGlobalOption(w):
		default:
			return true
		}
	}
	if subPos < 0 {
		return true
	}
	switch sub {
	case "commit", "merge", "tag":
		for i := subPos + 1; i < len(nonRedir); i++ {
			idx := nonRedir[i]
			w := tokens[idx].value
			if w == "--" {
				break
			}
			if (w == "-m" || w == "--message" || dshIsGitShortMessageFlag(w)) && i+1 < len(nonRedir) {
				nextIdx := nonRedir[i+1]
				if tokens[nextIdx].staticQuoted {
					skipIdx[nextIdx] = true
				}
				i++
				continue
			}
			if dshIsGitInlineMessageToken(tokens[idx].raw) {
				skipIdx[idx] = true
			}
		}
	case "grep":
		return dshMarkGrepSkippedTokens(tokens, nonRedir[subPos+1:], false, true, skipIdx)
	}
	return true
}

func dshIsGitShortMessageFlag(w string) bool {
	if len(w) < 2 || w[0] != '-' || w[1] == '-' || w[len(w)-1] != 'm' {
		return false
	}
	for i := 1; i < len(w)-1; i++ {
		switch w[i] {
		case 'a', 'q', 's', 'v', 'n', 'e', 'S':
		default:
			return false
		}
	}
	return true
}

func dshIsGitInlineMessageToken(raw string) bool {
	var rest string
	switch {
	case strings.HasPrefix(raw, "--message="):
		rest = strings.TrimPrefix(raw, "--message=")
	case len(raw) >= 3 && raw[0] == '-' && raw[1] != '-':
		if eq := strings.IndexByte(raw, '='); eq > 0 {
			if !dshIsGitShortMessageFlag(raw[:eq]) {
				return false
			}
			rest = raw[eq+1:]
		} else if strings.HasPrefix(raw, "-m") {
			rest = raw[2:]
		} else {
			return false
		}
	default:
		return false
	}
	return dshIsStaticQuotedLiteral(rest)
}

func dshIsStaticQuotedLiteral(s string) bool {
	if len(s) < 2 {
		return false
	}
	quote := s[0]
	if (quote != '\'' && quote != '"') || s[len(s)-1] != quote {
		return false
	}
	inner := s[1 : len(s)-1]
	if quote == '\'' {
		return !strings.ContainsRune(inner, '\'')
	}
	for i := 0; i < len(inner); i++ {
		if inner[i] == '\\' {
			if i+1 >= len(inner) {
				return false
			}
			i++
			continue
		}
		if inner[i] == '"' || inner[i] == '$' || inner[i] == '`' {
			return false
		}
	}
	return true
}

func dshMarkGrepSkippedTokens(tokens []dshShellToken, argIndices []int, isRG, isGitGrep bool, skipIdx map[int]bool) bool {
	sawPattern := false
	positional := -1
	unknownFlag := false
	for i := 0; i < len(argIndices); i++ {
		idx := argIndices[i]
		w := tokens[idx].value
		if w == "--" {
			break
		}
		if isRG && (w == "--pre" || w == "--pre-glob" || strings.HasPrefix(w, "--pre=") || strings.HasPrefix(w, "--pre-glob=")) {
			return false
		}
		if isGitGrep && (w == "-O" || w == "--open-files-in-pager" || strings.HasPrefix(w, "--open-files-in-pager=") || (strings.HasPrefix(w, "-O") && len(w) > 2)) {
			return false
		}
		// A cluster of boolean flags can end with a pattern option (-nf/path).
		if strings.HasPrefix(w, "-") && !strings.HasPrefix(w, "--") {
			if j := strings.IndexAny(w, "ef"); j > 1 {
				if !dshGrepBooleanFlag(w[:j], isRG, isGitGrep) {
					return false
				}
				w = "-" + w[j:]
			}
		}
		switch {
		case w == "-e", w == "--regexp", w == "-f", w == "--file":
			sawPattern = true
			i++
			if i >= len(argIndices) {
				return false
			}
			next := argIndices[i]
			if w == "-f" || w == "--file" {
				tokens[next].patternFile = tokens[next].value
			} else if tokens[next].staticQuoted {
				skipIdx[next] = true
			}
			continue
		case strings.HasPrefix(w, "-f"), strings.HasPrefix(w, "--file="):
			// Check the entire path in each cwd, including the leading slash
			// that the option prefix hides from the ordinary token scan.
			path, ok := strings.CutPrefix(w, "--file=")
			if !ok {
				path = w[2:]
			}
			tokens[idx].patternFile = path
			sawPattern = true
			continue
		case strings.HasPrefix(w, "-e"), strings.HasPrefix(w, "--regexp="),
			isRG && (w == "--files" || w == "--type-list"):
			sawPattern = true
			continue
		}
		if dshGrepTakesValueFlag(w, isRG, isGitGrep) {
			i++
			continue
		}
		if strings.HasPrefix(w, "-") && w != "-" {
			if strings.Contains(w, "=") || dshGrepBooleanFlag(w, isRG, isGitGrep) {
				continue
			}
			unknownFlag = true
			continue
		}
		if !sawPattern && !unknownFlag && positional < 0 {
			positional = idx
		}
	}
	// Later flags can turn even the first positional argument into a path.
	if !sawPattern && positional >= 0 && tokens[positional].staticQuoted {
		skipIdx[positional] = true
	}
	return true
}

func dshGrepTakesValueFlag(w string, isRG, isGitGrep bool) bool {
	switch w {
	case "-A", "-B", "-C", "-m", "--max-count", "--context", "--after-context", "--before-context",
		"-d", "--directories", "-D", "--devices", "--include", "--exclude", "--exclude-dir",
		"--label", "--binary-files", "--exclude-from":
		return true
	}
	if isRG {
		switch w {
		case "-g", "--glob", "--iglob", "-t", "--type", "-T", "--type-not", "--ignore-file",
			"--type-add", "--type-clear", "-M", "--max-columns", "-r", "--replace", "-E", "--encoding",
			"--engine", "--sort", "--sortr", "--path-separator", "--field-context-separator",
			"--color", "--colour", "--max-depth", "-j", "--threads":
			return true
		}
	}
	if isGitGrep {
		switch w {
		case "--parent-basename":
			return true
		}
	}
	return false
}

func dshGrepBooleanFlag(w string, isRG, isGitGrep bool) bool {
	switch w {
	case "--extended-regexp", "--fixed-strings", "--basic-regexp", "--perl-regexp",
		"--ignore-case", "--no-ignore-case", "--invert-match", "--word-regexp", "--line-regexp",
		"--count", "--files-with-matches", "--files-without-match", "--line-number", "--only-matching",
		"--quiet", "--silent", "--no-messages", "--recursive", "--dereference-recursive",
		"--with-filename", "--no-filename", "--text", "--null", "--null-data", "--initial-tab",
		"--byte-offset", "--line-buffered", "--color", "--colour":
		return true
	}
	if isRG {
		switch w {
		case "--heading", "--no-heading", "--break", "--vimgrep", "--json", "--smart-case",
			"--case-sensitive", "--hidden", "--no-ignore", "--no-ignore-vcs", "--no-ignore-dot",
			"--unrestricted", "--multiline", "--multiline-dotall", "--pcre2", "--no-line-number",
			"--stats", "--trace", "--follow", "--trim", "--passthru", "--crlf",
			"--one-file-system", "--search-zip":
			return true
		}
	}
	if isGitGrep {
		switch w {
		case "--cached", "--untracked", "--no-index", "--exclude-standard", "--recurse-submodules",
			"--full-name", "--function-context", "--show-function", "--break", "--heading",
			"--column", "--and", "--or", "--not", "--all-match", "--quiet":
			return true
		}
	}
	if len(w) >= 2 && w[0] == '-' && w[1] != '-' {
		for i := 1; i < len(w); i++ {
			if isRG && (w[i] == 'r' || w[i] == 'E' || w[i] == 'T') {
				return false
			}
			switch w[i] {
			case 'E', 'F', 'G', 'P', 'I', 'H', 'h', 'i', 'v', 'w', 'x', 'c', 'l', 'L',
				'n', 'o', 'q', 's', 'r', 'R', 'a', 'z', '0', 'Z', 'b', 'u', 'S', 'p', 'W', 'k', 'T', 'U':
			default:
				return false
			}
		}
		return true
	}
	return false
}

func dshIsOrbitCLIExecutable(word string) bool {
	if !filepath.IsAbs(word) {
		return false
	}
	cleaned := filepath.Clean(word)
	if exe := dshOrbitCLIExecutable(); exe != "" && filepath.IsAbs(exe) && cleaned == filepath.Clean(exe) {
		return true
	}
	if home := machineHome(); home != "" {
		orbitBin := filepath.Join(home, "bin", "orbit")
		if runtime.GOOS == "windows" {
			orbitBin += ".exe"
		}
		if filepath.IsAbs(orbitBin) && cleaned == filepath.Clean(orbitBin) {
			return true
		}
	}
	return false
}

func dshIsCataloguedOrbitCLICommand(args []string) bool {
	if len(args) == 0 {
		return false
	}
	if args[0] == "capabilities" {
		return true
	}
	for _, cli := range orbitCLICommands() {
		parts := strings.Fields(cli.words)
		if len(parts) == 0 || len(args) < len(parts) {
			continue
		}
		match := true
		for i, p := range parts {
			if args[i] != p {
				match = false
				break
			}
		}
		if match {
			return true
		}
	}
	return false
}

// dshWindowsPathWord reports a word that names a path the Windows way from outside the working directory: a drive
// (C:\x, C:/x, C:x), a share (\\server\x) or, on Windows, the current drive's root (\x).
func dshWindowsPathWord(word string) bool {
	if len(word) >= 2 && word[1] == ':' && (word[0] >= 'A' && word[0] <= 'Z' || word[0] >= 'a' && word[0] <= 'z') {
		return true
	}
	if runtime.GOOS == "windows" {
		return strings.HasPrefix(word, `\`)
	}
	return strings.HasPrefix(word, `\\`)
}

// dshStripQuotedHeredocs removes non-expanding input data before shell policy scanning.
func dshStripQuotedHeredocs(text string) (string, bool) {
	if !strings.Contains(text, "<<") && !strings.Contains(text, `<\`) {
		return text, true
	}
	var kept strings.Builder
	start := 0
	if _, ok := dshScanHeredocs(text, 0, false, &kept, &start); !ok {
		return "", false
	}
	kept.WriteString(text[start:])
	return kept.String(), true
}

// Only simple, fully quoted delimiter words are supported. Leaving ambiguous
// quote removal to Bash would let the policy skip the wrong lines.
var dshQuotedHeredocWord = regexp.MustCompile(`^[ \t]*(?:'([A-Za-z0-9_]+)'|"([A-Za-z0-9_]+)"|\\([A-Za-z0-9_]+))`)

func dshScanHeredocs(text string, i int, substitution bool, kept *strings.Builder, start *int) (int, bool) {
	type heredoc struct {
		word     string
		trimTabs bool
	}
	var pending []heredoc
	var quote byte
	inWord := false
	parens := 0
	lineStart := i
	for i < len(text) {
		c := text[i]
		switch {
		case quote == '\'':
			if c == quote {
				quote = 0
			}
		case c == '\\':
			if i+1 == len(text) {
				return 0, false
			}
			if text[i+1] != '\n' {
				inWord = true
			}
			i++
		case strings.HasPrefix(text[i:], "$((") ||
			(quote == 0 && (strings.HasPrefix(text[i:], "((") || (!inWord && strings.HasPrefix(text[i:], "[[")))):
			return 0, false
		case c == '$' && strings.HasPrefix(text[i:], "$("):
			end, ok := dshScanHeredocs(text, i+2, true, kept, start)
			if !ok {
				return 0, false
			}
			i, inWord = end-1, true
		case c == '`':
			end, body, ok := dshScanBacktick(text, i)
			if !ok || strings.Contains(body, "<<") {
				return 0, false
			}
			i, inWord = end-1, true
		case quote != 0:
			if c == quote {
				quote = 0
			}
		case c == '\'' || c == '"':
			quote, inWord = c, true
		case c == '#' && !inWord:
			end := strings.IndexByte(text[i:], '\n')
			if end < 0 {
				return len(text), !substitution && len(pending) == 0
			}
			i += end
			continue
		case c == '(':
			parens++
			inWord = false
		case c == ')':
			if substitution && parens == 0 {
				return i + 1, len(pending) == 0
			}
			parens--
			inWord = false
		case c == '<':
			inWord = false
			switch {
			case strings.HasPrefix(text[i:], "<<<"):
				i += 2
			case dshIsLineContinuation(text, i+1) > 0:
				return 0, false
			case strings.HasPrefix(text[i:], "<<"):
				if dshHeredocInterpreter.MatchString(text[lineStart:i]) {
					return 0, false
				}
				i += 2
				trimTabs := i < len(text) && text[i] == '-'
				if trimTabs {
					i++
				}
				match := dshQuotedHeredocWord.FindStringSubmatch(text[i:])
				if match == nil {
					return 0, false
				}
				i += len(match[0])
				if i < len(text) && (!dshIsShellDelimiter(text[i]) || text[i] == '\r') {
					return 0, false
				}
				pending = append(pending, heredoc{strings.Join(match[1:], ""), trimTabs})
				inWord = true
				continue
			}
		case c == '\n':
			if len(pending) > 0 {
				kept.WriteString(text[*start : i+1])
				i++
				for _, doc := range pending {
					for {
						line, _, hasNewline := strings.Cut(text[i:], "\n")
						i += len(line)
						if hasNewline {
							i++
						}
						if doc.trimTabs {
							line = strings.TrimLeft(line, "\t")
						}
						if line == doc.word {
							break
						}
						if !hasNewline {
							return 0, false
						}
					}
				}
				*start, pending = i, nil
				i--
			}
			lineStart, inWord = i+1, false
		default:
			// Bash treats a carriage return as part of a word.
			inWord = !dshIsShellDelimiter(c) || c == '\r'
		}
		i++
	}
	return i, !substitution && len(pending) == 0 && quote == 0
}

// Allow a single print or substitution command with optional numeric addresses.
// The substitution pattern and replacement may contain escaped delimiters.
var (
	dshSedPrint        = regexp.MustCompile(`^(?:[0-9]+(?:,[0-9]+)?)?p$`)
	dshSedSubstitution = regexp.MustCompile(`^(?:[0-9]+(?:,[0-9]+)?)?s/(?:\\[^\r\n]|[^/\\\r\n])*/(?:\\[^\r\n]|[^/\\\r\n])*/[gp0-9]*$`)
)

func dshReadOnlySed(tokens []dshShellToken, args []int) bool {
	hasScript, options := false, true
	for i := 0; i < len(args); i++ {
		tok := tokens[args[i]]
		if options {
			// Shell expansion could supply an option before sed sees its arguments.
			if len(tok.substBodies) > 0 || (!tok.staticQuoted && strings.ContainsAny(tok.raw, "*?[")) {
				return false
			}
			switch tok.value {
			case "--":
				options = false
				continue
			case "-n", "-E", "-r", "--quiet", "--silent", "--regexp-extended":
				continue
			case "-e", "--expression":
				i++
				if i == len(args) {
					return false
				}
				tok = tokens[args[i]]
			default:
				if strings.HasPrefix(tok.value, "-") && tok.value != "-" {
					return false
				}
				if hasScript {
					continue
				}
			}
		} else if hasScript {
			continue
		}
		if !dshSedPrint.MatchString(tok.value) && !(tok.staticQuoted && dshSedSubstitution.MatchString(tok.value)) {
			return false
		}
		hasScript = true
	}
	return hasScript
}
