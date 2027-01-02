package main

import (
	"bufio"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestClaudeSlashCommandToken(t *testing.T) {
	cases := []struct {
		text     string
		wantName string
		wantRest string
	}{
		{"/help 有答复，两次长文也发了，再核对下", "help", "有答复，两次长文也发了，再核对下"},
		{"/help", "help", ""},
		{"/compact keep the plan", "compact", "keep the plan"},
		{"/plugin:skill\targ1 arg2", "plugin:skill", "arg1 arg2"},
		{"/code-review\nline two", "code-review", "line two"},
		{" /help 有答复", "", ""},
		{"/root/x is missing", "", ""},
		{"// TODO: check this", "", ""},
		{"/删掉这个目录", "", ""},
		{"/", "", ""},
		{"", "", ""},
	}
	for _, c := range cases {
		name, rest := claudeSlashCommandToken(c.text)
		if name != c.wantName || rest != c.wantRest {
			t.Errorf("claudeSlashCommandToken(%q) = (%q, %q), want (%q, %q)",
				c.text, name, rest, c.wantName, c.wantRest)
		}
	}
}

func TestClaudeSessionSlashCommandsEligibility(t *testing.T) {
	home, work, scratch := t.TempDir(), t.TempDir(), t.TempDir()
	t.Setenv("HOME", home)

	prev := slashReg
	slashReg = newSlashRegistry(filepath.Join(t.TempDir(), "reg.json"))
	defer func() { slashReg = prev }()

	var s claudeSessionSlashCommands

	// Cold start (empty slashReg, before init): TUI-only commands and `/new` are treated as prose,
	// while runnable commands like `/compact` stay bare.
	for _, prose := range []string{
		"/help 有答复，两次长文也发了，再核对下",
		"/help",
		"/login 页面打不开",
		"/status 接口返回 500",
		"/plan 怎么写",
		"/diff 显示不对",
		"/tasks 列表很慢",
		"/sandbox 启动失败",
		"/new 有答复",
		"/clear 按钮没反应",
	} {
		if s.isRunnableCommand(prose, work, scratch) {
			t.Errorf("cold start: %q treated as runnable command, want prose", prose)
		}
	}
	if !s.isRunnableCommand("/compact keep the plan", work, scratch) {
		t.Error("cold start: /compact should be runnable")
	}

	// On-disk repository assets (including `.agents/skills/upgrade/SKILL.md` shadowing TUI `/upgrade`
	// and namespaced `.claude/commands/ns/deploy.md`) are recognized even before `init`.
	if err := os.MkdirAll(filepath.Join(work, ".agents", "skills", "upgrade"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(work, ".agents", "skills", "upgrade", "SKILL.md"),
		[]byte("---\nname: upgrade\ndescription: deploy stack\n---\nUpgrade body\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(work, ".claude", "commands", "ns"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(work, ".claude", "commands", "ns", "deploy.md"),
		[]byte("Deploy instructions\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	writeClaudeManagedPlugin(scratch)

	for _, cmd := range []string{"/upgrade", "/ns:deploy prod", "/orbit:playbooks"} {
		if !s.isRunnableCommand(cmd, work, scratch) {
			t.Errorf("on-disk asset %q was not recognized as runnable", cmd)
		}
	}

	// Once `system`/`init` arrives, its `slash_commands` + `skills` (minus non-skill
	// `terminal_slash_commands`) govern the session.
	s.noteInit(map[string]interface{}{
		"type":                    "system",
		"subtype":                 "init",
		"slash_commands":          []interface{}{"compact", "clear", "code-review", "doctor", "color", "focus", "__remote-workflow"},
		"skills":                  []interface{}{"code-review", "doctor"},
		"terminal_slash_commands": []interface{}{"doctor", "color", "focus"},
	})

	for text, want := range map[string]bool{
		"/compact":                 true,
		"/code-review check login": true,
		"/doctor 有答复":              true, // doctor is a skill as well as in terminal_slash_commands
		"/clear":                   true, // bare /clear has no prose arguments
		"/clear 按钮没反应":             false,
		"/color 有答复":               false, // terminal-only, not a skill
		"/focus 在哪":                false, // terminal-only, not a skill
		"/help 有答复，两次长文也发了，再核对下": false,
		"/new 有答复":  false,
		"/api 接口报错": false,
		"/upgrade":  true, // still present on disk in .agents/skills/upgrade
	} {
		if got := s.isRunnableCommand(text, work, scratch); got != want {
			t.Errorf("after init: isRunnableCommand(%q) = %v, want %v", text, got, want)
		}
	}
}

// Prose beginning with `/help` must not be fed to Claude Code with `/` at byte 0 (where Claude's TUI
// command dispatcher intercepts it with "/help isn't available in this environment."), while Orbit's
// own `user` event keeps the person's exact words and post-compaction notes are not held back.
func TestProseStartingWithHelpIsEscapedForClaudeAndKeepsUserText(t *testing.T) {
	prev := slashReg
	slashReg = newSlashRegistry(filepath.Join(t.TempDir(), "reg.json"))
	slashReg.learn([]string{"compact", "code-review"}, []string{"code-review"})
	defer func() { slashReg = prev }()

	pool := newSessionPoolWithClock(1, newFakePoolClock())
	s := superviseClaudeSession(t, pool,
		fakeStep{Await: "user"},
		fakeStep{Emit: "replay_user"},
		fakeStep{Emit: "system_init"},
		fakeStep{Emit: "system_status", Subtype: "compact_boundary"},
		fakeStep{Emit: "result", Text: "ok"},
		fakeStep{Await: "user"},
		fakeStep{Emit: "replay_user"},
		fakeStep{Emit: "result", Text: "checked"},
		fakeStep{Await: "user"},
		fakeStep{Emit: "replay_user"},
		fakeStep{Emit: "result", Text: "reviewed"},
		fakeStep{Await: "user"},
		fakeStep{Emit: "replay_user"},
		fakeStep{Emit: "result", Text: "checked again"},
	)
	claimAndSend := func(turnID, content string) {
		claim := *s.job
		if _, ok := pool.activate(&claim); !ok {
			t.Fatalf("the parked session could not be claimed for %s", turnID)
		}
		s.queue(RunInboxResponse{TurnID: turnID, Kind: "message", Content: content})
		s.awaitParked(turnID)
	}

	const helpProse = "/help 有答复，两次长文也发了，再核对下"
	s.awaitParked("turn-1")
	// Turn 2 follows a compaction: because `/help …` is prose rather than a runnable command, it
	// carries the reset note at once instead of deferring it.
	claimAndSend("turn-2", helpProse)
	// Turn 3 is a real skill: it goes through bare at byte 0.
	claimAndSend("turn-3", "/code-review check dingtalk")
	// Turn 4 has no pending note: `/help …` gets a single leading space so byte 0 is not `/`.
	claimAndSend("turn-4", helpProse)

	note := withContextResetNote("", true, s.job.insideRecordedWork())
	if got := fedText(t, s, 1); got != note+"\n\n"+helpProse {
		t.Errorf("turn 2 fedText = %q, want reset note + prose", got)
	}
	if got := fedText(t, s, 2); got != "/code-review check dingtalk" {
		t.Errorf("turn 3 fedText = %q, want bare skill invocation", got)
	}
	if got := fedText(t, s, 3); got != " "+helpProse {
		t.Errorf("turn 4 fedText = %q, want leading-space escaped %q", got, " "+helpProse)
	}

	userEvents := s.eventsOf(func(e RunEvent) bool { return e.Type == evUser })
	var sawVerbatim bool
	for _, e := range userEvents {
		txt := asString(e.Payload["text"])
		if strings.HasPrefix(txt, " /help") {
			t.Errorf("user event leaked leading space into transcript: %q", txt)
		}
		if txt == helpProse {
			sawVerbatim = true
		}
	}
	if !sawVerbatim {
		t.Errorf("expected verbatim %q in user events, got %+v", helpProse, userEvents)
	}
}

// Hermetic probe against the real `claude` binary (with ANTHROPIC_BASE_URL pointed at a loopback
// server): proves that `/help 有答复，两次长文也发了，再核对下` reaches `/v1/messages` and returns the model's
// reply instead of Claude Code's client-side "/help isn't available in this environment.".
func TestRealClaudeProseStartingWithHelpReachesTheModel(t *testing.T) {
	requireRealClaude(t)

	var apiCalls atomic.Int32
	const cannedAnswer = "已核对两条长文与 /help 答复。"
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		if r.Method != http.MethodPost || !strings.HasSuffix(r.URL.Path, "/v1/messages") {
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{}`))
			return
		}
		var req struct {
			OutputConfig map[string]interface{} `json:"output_config"`
		}
		_ = json.Unmarshal(body, &req)
		if _, side := req.OutputConfig["format"]; side {
			writeCannedStream(w, textReply(`{"title":"help check","isNewTopic":false}`))
			return
		}
		apiCalls.Add(1)
		writeCannedStream(w, textReply(cannedAnswer))
	}))
	t.Cleanup(api.Close)

	work, home, scratch := t.TempDir(), t.TempDir(), t.TempDir()
	if err := os.WriteFile(filepath.Join(home, ".claude.json"),
		[]byte(`{"hasCompletedOnboarding":true}`), 0o600); err != nil {
		t.Fatal(err)
	}
	job := &ClaimedSession{
		SessionID:   "real-claude-help-prose",
		SessionUUID: newContractSessionUUID(t),
		Provider:    providerClaude,
		Agent: AgentExecConfig{
			Provider:       providerClaude,
			Model:          effortProbeModel,
			PermissionMode: "default",
			Env: map[string]string{
				"HOME":                 home,
				"CLAUDE_CONFIG_DIR":    t.TempDir(),
				"ANTHROPIC_BASE_URL":   api.URL,
				"ANTHROPIC_AUTH_TOKEN": "orbit-help-prose-probe",
			},
		},
	}

	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	proc, err := spawnClaude(ctx, job, work, realClaudeTransportArgs(job))
	if err != nil {
		t.Fatalf("spawning claude: %v", err)
	}
	rt := newClaudeRuntime(proc)
	t.Cleanup(func() {
		cancel()
		_ = rt.wait()
	})

	const helpProse = "/help 有答复，两次长文也发了，再核对下"
	var sessionSlash claudeSessionSlashCommands
	feedText := helpProse
	if !sessionSlash.isRunnableCommand(helpProse, work, scratch) && isClaudeSlashCommand(feedText) {
		feedText = " " + feedText
	}
	if err := rt.send(userFrame(job.SessionUUID, []map[string]interface{}{
		{"type": "text", "text": feedText},
	})); err != nil {
		t.Fatalf("feeding turn: %v", err)
	}

	sc := bufio.NewScanner(proc.stdout)
	sc.Buffer(make([]byte, 0, 64*1024), 4*1024*1024)
	var resultText string
	for sc.Scan() {
		var msg map[string]interface{}
		if json.Unmarshal(sc.Bytes(), &msg) != nil {
			continue
		}
		sessionSlash.noteInit(msg)
		if msg["type"] == "result" {
			resultText, _ = msg["result"].(string)
			break
		}
	}
	if apiCalls.Load() == 0 {
		t.Fatalf("claude answered locally without calling the model: result = %q", resultText)
	}
	if resultText != cannedAnswer {
		t.Fatalf("result = %q, want %q", resultText, cannedAnswer)
	}
}
