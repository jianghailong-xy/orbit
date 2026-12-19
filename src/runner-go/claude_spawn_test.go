package main

import (
	"bufio"
	"context"
	"encoding/json"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func claudeSpawnJob(t *testing.T) *ClaimedSession {
	t.Helper()
	t.Setenv("ORBIT_HOME", t.TempDir())
	return &ClaimedSession{
		SessionID:   "sess-1",
		SessionUUID: "11111111-2222-3333-4444-555555555555",
		// The two pieces of user text a claim carries. Neither belongs on a command line.
		Title:  "please rename the widget",
		Prompt: "rename the widget and explain why",
		Agent: AgentExecConfig{
			Model:          "claude-opus-5",
			PermissionMode: "acceptEdits",
		},
	}
}

// The transport contract, read off the argv: print mode, stream-json both ways, and
// --replay-user-messages so a turn written to stdin is echoed back as delivered.
func TestClaudeCommandArgsAskForBidirectionalStreamJSON(t *testing.T) {
	args := claudeCommandArgs(claudeSpawnJob(t), t.TempDir(), true)
	for _, want := range [][]string{
		{"-p"},
		{"--input-format", "stream-json"},
		{"--output-format", "stream-json"},
		{"--replay-user-messages"},
		{"--verbose"},
	} {
		if !containsArgs(args, want) {
			t.Errorf("argv %v is missing %v", args, want)
		}
	}
}

// The CLI has no `ultra` level: Orbit's Ultra is ultracode, the name the CLI takes it by.
// Every other effort is passed as the level it already is.
func TestClaudeCommandArgsSpellUltraAsUltracode(t *testing.T) {
	job := claudeSpawnJob(t)
	for effort, want := range map[string]string{"ultra": "ultracode", "xhigh": "xhigh", "max": "max"} {
		job.Agent.Effort = effort
		if args := claudeCommandArgs(job, t.TempDir(), true); !containsArgs(args, []string{"--effort", want}) {
			t.Errorf("effort %q: argv %v is missing --effort %s", effort, args, want)
		}
	}
}

// A persistent-JSONL provider takes every turn as a `user` frame on stdin, so nothing the
// user typed may reach argv — not as a positional prompt, and not smuggled into a flag.
func TestClaudeCommandArgsKeepThePromptOffTheCommandLine(t *testing.T) {
	job := claudeSpawnJob(t)
	args := claudeCommandArgs(job, t.TempDir(), true)
	for _, arg := range args {
		if strings.Contains(arg, job.Prompt) || strings.Contains(arg, job.Title) {
			t.Errorf("argv carries user text: %q", arg)
		}
	}
	for i, arg := range args {
		if strings.HasPrefix(arg, "-") {
			continue
		}
		if i == 0 || !strings.HasPrefix(args[i-1], "-") {
			t.Errorf("argv[%d] = %q is a positional argument; claude takes its prompt on stdin (argv %v)", i, arg, args)
		}
	}
}

// A first spawn opens the conversation; every later one continues it.
func TestClaudeCommandArgsOpenThenResumeTheSameConversation(t *testing.T) {
	job := claudeSpawnJob(t)
	if got := claudeCommandArgs(job, t.TempDir(), true); !containsArgs(got, []string{"--session-id", job.SessionUUID}) {
		t.Errorf("first spawn argv %v does not open %s", got, job.SessionUUID)
	}
	if got := claudeCommandArgs(job, t.TempDir(), false); !containsArgs(got, []string{"--resume", job.SessionUUID}) {
		t.Errorf("re-spawn argv %v does not resume %s", got, job.SessionUUID)
	}
}

// A reclaim is not only a session that was already running: reclaimMissingSessions also picks
// up a row the server flipped PENDING -> RUNNING before its claim response was lost, for which
// no engine was ever spawned. No machine has a conversation under that id, and Orbit has stored
// no events for it (MaxSeq 0), so resuming it dies with "No conversation found with session ID"
// instead of answering the user's first message. Open it instead.
func TestClaudeSpawnOpensAReclaimedSessionThatNeverRan(t *testing.T) {
	job := claudeSpawnJob(t)
	job.Reclaimed = true
	job.MaxSeq = 0
	got := claudeCommandArgs(job, t.TempDir(), firstSpawnFor(job))
	if !containsArgs(got, []string{"--session-id", job.SessionUUID}) {
		t.Errorf("argv %v does not open %s for a reclaimed session that never spawned an engine", got, job.SessionUUID)
	}
	if containsArgs(got, []string{"--resume", job.SessionUUID}) {
		t.Errorf("argv %v resumes a conversation that was never opened", got)
	}
}

// The reclaim that --resume exists for is still the common one: stored history means an engine
// ran, so the conversation exists and must be continued rather than reopened.
func TestClaudeSpawnResumesAReclaimedSessionWithHistory(t *testing.T) {
	job := claudeSpawnJob(t)
	job.Reclaimed = true
	job.MaxSeq = 12
	got := claudeCommandArgs(job, t.TempDir(), firstSpawnFor(job))
	if !containsArgs(got, []string{"--resume", job.SessionUUID}) {
		t.Errorf("argv %v does not resume %s for a reclaimed session with history", got, job.SessionUUID)
	}
	if containsArgs(got, []string{"--session-id", job.SessionUUID}) {
		t.Errorf("argv %v reopens a conversation that already exists", got)
	}
}

// runInteractiveSession decides firstSpawn twice — once for the claim it starts on, once more
// when reserveEngine hands a cold supervisor a fresher claim. Both must reach the same rule:
// an inline copy at either site silently reverts the one above after a claim refresh, which no
// argv test can see. Asserted in the source because the second site is only reachable through a
// live pool and a refreshed claim.
//
// The claim is not the only evidence there is, and this test would otherwise forbid the other
// kind: runClaudeSessionProcess answers firstSpawn back with what the transcript rebuild actually
// found on this machine, and opens the conversation when it found nothing (session.go, beside
// ensureClaudeTranscript). That is a different question, asked later, so it is pinned by its own
// shape instead — one such correction, and it must sit under the rebuild call it answers. An
// inlined claim rule is spelled neither way and is still caught.
func TestBothFirstSpawnSitesShareOneRule(t *testing.T) {
	source, err := readGoSource("session.go")
	if err != nil {
		t.Fatal(err)
	}
	lines := strings.Split(string(source), "\n")
	claimDerivations, openedInstead := 0, 0
	for i, line := range lines {
		trimmed := strings.TrimSpace(line)
		if !strings.HasPrefix(trimmed, "firstSpawn :=") && !strings.HasPrefix(trimmed, "firstSpawn =") {
			continue
		}
		// `firstSpawn = false` after a spawn is the loop's own bookkeeping, not a rule.
		if strings.HasSuffix(trimmed, "= false") {
			continue
		}
		if trimmed == "firstSpawn = true" {
			openedInstead++
			if prev := strings.TrimSpace(lines[i-1]); !strings.HasPrefix(prev, "if !ensureClaudeTranscript(") {
				t.Errorf("session.go opens a conversation (%q) somewhere other than a rebuild result (%q)", trimmed, prev)
			}
			continue
		}
		claimDerivations++
		if !strings.Contains(trimmed, "firstSpawnFor(job)") {
			t.Errorf("session.go derives firstSpawn inline (%q); both sites must call firstSpawnFor", trimmed)
		}
	}
	if claimDerivations != 2 {
		t.Errorf("found %d firstSpawn derivations in session.go, want the 2 runInteractiveSession makes", claimDerivations)
	}
	if openedInstead != 1 {
		t.Errorf("found %d post-rebuild corrections in session.go, want the 1 runClaudeSessionProcess makes", openedInstead)
	}
}

// End to end against the fake CLI: the flags we build are the flags the process is started
// with, the handle's stdin is a real open pipe, and `result` is a turn boundary — the same
// process takes the next turn, with no second spawn.
func TestSpawnClaudeDrivesOneProcessAcrossTurns(t *testing.T) {
	fake := newFakeClaude(t,
		fakeStep{Await: "user"},
		fakeStep{Emit: "system_init"},
		fakeStep{Emit: "assistant", Text: "first"},
		fakeStep{Emit: "result", Text: "first"},
		fakeStep{Await: "user"},
		fakeStep{Emit: "result", Text: "second"},
	)
	job := claudeSpawnJob(t)
	t.Setenv("PATH", fake.Dir+string(os.PathListSeparator)+os.Getenv("PATH"))

	execDir := t.TempDir()
	args := claudeCommandArgs(job, t.TempDir(), true)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	proc, err := spawnClaude(ctx, job, execDir, args)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { proc.stdin.Close(); proc.cmd.Wait() })

	frames := readFrames(t, proc.stdout)
	for _, turn := range []string{"rename the widget", "and now revert it"} {
		if _, err := io.WriteString(proc.stdin, userFrame(job.SessionUUID, []map[string]interface{}{
			{"type": "text", "text": turn},
		})); err != nil {
			t.Fatalf("write turn to claude stdin: %v", err)
		}
		if got := waitFrameType(t, frames, "result"); got["result"] == nil {
			t.Errorf("result frame without a result: %v", got)
		}
	}

	spawns := fake.Spawns()
	if len(spawns) != 1 {
		t.Fatalf("claude was spawned %d time(s), want 1 for a whole session", len(spawns))
	}
	if diff := argvDiff(spawns[0].Argv, args); diff != "" {
		t.Errorf("the process was started with different flags than we built: %s", diff)
	}
	if spawns[0].Cwd != resolvedPath(t, execDir) {
		t.Errorf("claude cwd = %q, want %q", spawns[0].Cwd, execDir)
	}
	stdin := fake.WaitStdin(2)
	for i, want := range []string{"rename the widget", "and now revert it"} {
		if got := userFrameText(t, stdin[i]); got != want {
			t.Errorf("stdin frame %d carried %q, want %q", i, got, want)
		}
	}
}

// stderr is a pipe of its own, not folded into stdout: the session loop scans it for
// startup refusals that never appear as stream-json.
func TestSpawnClaudeGivesStderrItsOwnPipe(t *testing.T) {
	fake := newFakeClaude(t, fakeStep{Emit: "no-such-frame"})
	job := claudeSpawnJob(t)
	t.Setenv("PATH", fake.Dir+string(os.PathListSeparator)+os.Getenv("PATH"))

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	proc, err := spawnClaude(ctx, job, t.TempDir(), claudeCommandArgs(job, t.TempDir(), true))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { proc.stdin.Close(); proc.cmd.Wait() })
	out, err := io.ReadAll(proc.stderr)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(out), "unknown emit") {
		t.Errorf("stderr pipe carried %q, want the CLI's complaint", out)
	}
	if got, err := io.ReadAll(proc.stdout); err != nil || len(got) != 0 {
		t.Errorf("stdout = %q, %v; want it empty and separate from stderr", got, err)
	}
}

// ---------------------------------------------------------------------------

// containsArgs reports whether want appears in args as a contiguous run.
func containsArgs(args, want []string) bool {
	for i := 0; i+len(want) <= len(args); i++ {
		if equalArgs(args[i:i+len(want)], want) {
			return true
		}
	}
	return false
}

func equalArgs(a, b []string) bool {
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

func argvDiff(got, want []string) string {
	if equalArgs(got, want) {
		return ""
	}
	return "\n got: " + strings.Join(got, " ") + "\nwant: " + strings.Join(want, " ")
}

// readFrames decodes the CLI's stdout into stream-json frames, so a test can wait on the
// protocol instead of on a duration.
func readFrames(t *testing.T, stdout io.Reader) <-chan map[string]interface{} {
	t.Helper()
	out := make(chan map[string]interface{}, 64)
	go func() {
		defer close(out)
		sc := bufio.NewScanner(stdout)
		sc.Buffer(make([]byte, 0, 64*1024), 8*1024*1024)
		for sc.Scan() {
			var m map[string]interface{}
			if json.Unmarshal(sc.Bytes(), &m) == nil {
				out <- m
			}
		}
	}()
	return out
}

func waitFrameType(t *testing.T, frames <-chan map[string]interface{}, frameType string) map[string]interface{} {
	t.Helper()
	return waitFrameTypeWithin(t, frames, frameType, fakeClaudeTimeout)
}

// waitFrameTypeWithin is waitFrameType for a CLI slower than the fake: a real one, which on a
// loaded machine can take longer than fakeClaudeTimeout just to start.
func waitFrameTypeWithin(t *testing.T, frames <-chan map[string]interface{}, frameType string, within time.Duration) map[string]interface{} {
	t.Helper()
	for {
		select {
		case m, ok := <-frames:
			if !ok {
				t.Fatalf("claude stdout closed before a %q frame", frameType)
			}
			if m["type"] == frameType {
				return m
			}
		case <-time.After(within):
			t.Fatalf("timed out waiting for a %q frame", frameType)
		}
	}
}

// resolvedPath matches the fake's os.Getwd() against a t.TempDir() that may sit behind a
// symlink (/var -> /private/var on macOS).
func resolvedPath(t *testing.T, path string) string {
	t.Helper()
	resolved, err := filepath.EvalSymlinks(path)
	if err != nil {
		return path
	}
	return resolved
}

func userFrameText(t *testing.T, frame map[string]interface{}) string {
	t.Helper()
	msg, _ := frame["message"].(map[string]interface{})
	content, _ := msg["content"].([]interface{})
	for _, block := range content {
		b, _ := block.(map[string]interface{})
		if b["type"] == "text" {
			text, _ := b["text"].(string)
			return text
		}
	}
	t.Fatalf("no text block in user frame %v", frame)
	return ""
}

// settingsFileFrom reads back the settings file a spawn's argv points at, or nil when the
// spawn passed none. The file is the whole of Orbit's say over what the engine's own
// configuration is, so tests read it rather than the map that built it.
func settingsFileFrom(t *testing.T, args []string) map[string]interface{} {
	t.Helper()
	for i, arg := range args {
		if arg != "--settings" || i+1 >= len(args) {
			continue
		}
		data, err := os.ReadFile(args[i+1])
		if err != nil {
			t.Fatalf("reading the settings file at %q: %v", args[i+1], err)
		}
		var settings map[string]interface{}
		if err := json.Unmarshal(data, &settings); err != nil {
			t.Fatalf("the settings file is not JSON: %v", err)
		}
		return settings
	}
	return nil
}

// A fast-mode session asks for it in the settings file, because the CLI has no flag for it
// and refuses the setting outright in a headless session unless the flag-settings layer —
// this file — is the one asking. TestRealClaudeFastModeSettingReachesTheAPIRequests holds
// that claim to the requests a real engine makes.
func TestClaudeCommandArgsAskForFastModeInTheSettingsFile(t *testing.T) {
	job := claudeSpawnJob(t)
	job.Agent.FastMode = true
	settings := settingsFileFrom(t, claudeCommandArgs(job, t.TempDir(), true))
	if settings == nil {
		t.Fatalf("a fast-mode spawn passed no --settings at all, so nothing asked for it")
	}
	if settings["fastMode"] != true {
		t.Errorf("settings %v carry fastMode %v, want true", settings, settings["fastMode"])
	}
}

// Off is the engine's own default, so Orbit says nothing rather than saying false: a key
// here is a second place claiming to decide it, and one that would go stale on its own.
func TestClaudeCommandArgsLeaveFastModeUnsaidWhenItIsOff(t *testing.T) {
	settings := settingsFileFrom(t, claudeCommandArgs(claudeSpawnJob(t), t.TempDir(), true))
	if settings == nil {
		return // no settings file at all says nothing about fast mode, which is the point
	}
	if _, said := settings["fastMode"]; said {
		t.Errorf("settings %v mention fastMode, want the key absent when the session is not in it", settings)
	}
}

// The account signed in on this runner is quota, not capability: whatever it has enabled at
// claude.ai — connectors, synced plugins, synced skills — is switched off in every spawn's
// settings file, so the same session offers the same tools on the next account, and an
// unauthorized connector never sends the agent to ask a human for an OAuth flow a headless
// session cannot run.
func TestClaudeCommandArgsTurnOffAccountSuppliedCapability(t *testing.T) {
	settings := settingsFileFrom(t, claudeCommandArgs(claudeSpawnJob(t), t.TempDir(), true))
	if settings == nil {
		t.Fatalf("a spawn passed no --settings, so nothing switched the account's own servers off")
	}
	for _, want := range []struct {
		key  string
		want interface{}
	}{
		{"disableClaudeAiConnectors", true},
		{"syncClaudeAiPlugins", false},
		{"syncClaudeAiSkills", false},
	} {
		if got := settings[want.key]; got != want.want {
			t.Errorf("settings %v carry %s = %v, want %v", settings, want.key, got, want.want)
		}
	}
}

// POLICY_GATE and LANDING_VERIFIER sessions run unattended under Claude Code: they keep the
// permission_prompt bridge, pre-allow their read-only/verification tools without exposing general
// Orbit CLI write commands, default to auto permission mode when unset, and POLICY_GATE disallows
// file-editing built-in tools so it cannot mutate the repository.
func TestClaudeCommandArgsLandingRolesUnattendedAndIsolated(t *testing.T) {
	t.Run("POLICY_GATE", func(t *testing.T) {
		job := claudeSpawnJob(t)
		job.OpenedBy = openedByPolicyGate
		job.Agent.PermissionMode = ""
		job.Agent.AllowedTools = []string{"mcp__orbit__*"}
		args := claudeCommandArgs(job, t.TempDir(), true)

		if !containsArgs(args, []string{"--permission-mode", "auto"}) {
			t.Fatalf("POLICY_GATE argv missing --permission-mode auto: %v", args)
		}
		if !containsArgs(args, []string{"--permission-prompt-tool", claudeToolName("permission_prompt")}) {
			t.Fatalf("POLICY_GATE argv missing --permission-prompt-tool: %v", args)
		}
		allowed := argValue(args, "--allowedTools")
		for _, want := range []string{
			"ToolSearch", "Read", "Grep", "Glob",
			claudeToolName("wiki_search"),
			claudeToolName("wiki_read"),
			claudeToolName("wiki_get"),
			claudeToolName(policyGateSubmitPlanTool),
			claudeToolName(policyGateRecordVerdictTool),
			claudeToolName(policyGateAmendPlanTool),
		} {
			if !strings.Contains(","+allowed+",", ","+want+",") {
				t.Errorf("POLICY_GATE --allowedTools missing %q: %s", want, allowed)
			}
		}
		if strings.Contains(allowed, "Bash(") {
			t.Errorf("POLICY_GATE --allowedTools must not pre-approve general Orbit CLI Bash rules: %s", allowed)
		}
		disallowed := argValue(args, "--disallowedTools")
		for _, editTool := range subagentReadonlyDisallowed {
			if !strings.Contains(","+disallowed+",", ","+editTool+",") {
				t.Errorf("POLICY_GATE --disallowedTools missing %q: %s", editTool, disallowed)
			}
		}
	})

	t.Run("LANDING_VERIFIER", func(t *testing.T) {
		job := claudeSpawnJob(t)
		job.OpenedBy = openedByLandingVerifier
		job.Agent.PermissionMode = "auto"
		job.Agent.AllowedTools = []string{"mcp__orbit__*"}
		args := claudeCommandArgs(job, t.TempDir(), true)

		if !containsArgs(args, []string{"--permission-mode", "auto"}) {
			t.Fatalf("LANDING_VERIFIER argv missing --permission-mode auto: %v", args)
		}
		if !containsArgs(args, []string{"--permission-prompt-tool", claudeToolName("permission_prompt")}) {
			t.Fatalf("LANDING_VERIFIER argv missing --permission-prompt-tool: %v", args)
		}
		allowed := argValue(args, "--allowedTools")
		for _, want := range []string{
			"ToolSearch", "Read", "Grep", "Glob",
			claudeToolName("file_upload"),
			claudeToolName("bg_run"),
			claudeToolName("sandbox_create"),
			claudeToolName("browser_open"),
			claudeToolName(verifierReportStepResultTool),
		} {
			if !strings.Contains(","+allowed+",", ","+want+",") {
				t.Errorf("LANDING_VERIFIER --allowedTools missing %q: %s", want, allowed)
			}
		}
		if strings.Contains(allowed, "Bash(") {
			t.Errorf("LANDING_VERIFIER --allowedTools must not pre-approve general Orbit CLI Bash rules: %s", allowed)
		}
	})
}
