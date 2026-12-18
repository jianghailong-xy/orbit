//go:build linux || darwin

package main

// .agents config that appears while an ACP session's agy is running, and an agent's own writes under .agents/.
// agy loads a checkout's .agents/hooks.json from the next prompt on, so the guard runs again before every prompt
// a running agy is sent; and ACP Auto and Accept Edits run agy in accept-edits, which writes the workspace without
// asking, so the session's settings.json makes agy ask for writes under .agents/ (agyACPConfigAskRules).

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"sync"
	"testing"
	"time"
)

func fakeAgyPrompts(t *testing.T, rec string) int {
	t.Helper()
	data, err := os.ReadFile(filepath.Join(rec, "prompts.log"))
	if err != nil && !os.IsNotExist(err) {
		t.Fatal(err)
	}
	return strings.Count(string(data), "prompt\n")
}

func requireSessionEnded(t *testing.T, done <-chan struct{}) {
	t.Helper()
	select {
	case <-done:
	case <-time.After(10 * time.Second):
		t.Fatal("the session kept running after the guard refused")
	}
}

// .agents/hooks.json appears between two turns of one agy process, in Auto and in Accept Edits: the next turn is
// refused in the guard's words before agy is sent it, agy is stopped, and the session ends.
func TestAntigravityACPEndsTheSessionWhenAgentsConfigAppearsBetweenTurns(t *testing.T) {
	for _, mode := range []string{"auto", "acceptEdits"} {
		t.Run(mode, func(t *testing.T) {
			h, rec := newFakeAgyACPHarness(t)
			_, done := h.start(h.job("s-mid-"+mode, mode, ""))

			h.inbox <- RunInboxResponse{Kind: "message", TurnID: "t1", Content: "hi"}
			if c := h.nextCompletion(10 * time.Second); c.TurnID != "t1" || c.Status != stSucceeded {
				t.Fatalf("first turn = %+v, want t1 succeeded", c)
			}
			writeAgentsHooks(t, h.execDir)

			h.inbox <- RunInboxResponse{Kind: "message", TurnID: "t2", Content: "again"}
			requireGuardRefusal(t, h, h.nextCompletion(10*time.Second), "t2")
			requireSessionEnded(t, done)
			if n := fakeAgyPrompts(t, rec); n != 1 {
				t.Fatalf("agy was sent %d prompts, want only the first turn's", n)
			}
			if spawns := fakeAgySpawns(t, rec); len(spawns) != 1 {
				t.Fatalf("spawns = %q, want the one agy, and none after the refusal", spawns)
			}
		})
	}
}

func newAgentsGuardDriver(t *testing.T, mode string) (*agyACPDriver, chan agyACPRPCMessage, *[]TurnCompleteRequest) {
	t.Helper()
	client, seen := newMockAgyACPClient(t, nil)
	execDir := t.TempDir()
	writeAgentsHooks(t, execDir)
	completed := &[]TurnCompleteRequest{}
	d := &agyACPDriver{
		ctx:       context.Background(),
		job:       &ClaimedSession{SessionID: "s-agents", Provider: providerAntigravity, Agent: AgentExecConfig{PermissionMode: mode}},
		execDir:   execDir,
		client:    client,
		sessionID: "acp-s1",
		emit:      func(string, map[string]interface{}) {},
		emitFor:   func(string, string, map[string]interface{}) {},
		setTurn:   func(string) {},
		completeTurn: func(req TurnCompleteRequest, _ ...context.Context) error {
			*completed = append(*completed, req)
			return nil
		},
		turn: newAgyACPActiveTurn(context.Background(), "t1", "1"),
	}
	return d, seen, completed
}

func requireNoPromptSent(t *testing.T, seen chan agyACPRPCMessage) {
	t.Helper()
	for {
		select {
		case msg := <-seen:
			if msg.Method == "session/prompt" {
				t.Fatalf("agy was sent a prompt: %s", msg.Params)
			}
		default:
			return
		}
	}
}

// A steer is a prompt too: with .agents/hooks.json present it is refused, the turn it steered fails in the guard's
// words, and agy is stopped.
func TestAntigravityACPRefusesASteerOnceAgentsConfigAppeared(t *testing.T) {
	d, seen, completed := newAgentsGuardDriver(t, "auto")
	want := guardAntigravityProjectConfig(d.execDir, "auto").Error()
	done := make(chan struct{})
	d.handleSteerSubmit(agyACPSteerSubmit{
		resp:       &RunInboxResponse{Kind: "steer", TurnID: "s1", TargetTurnID: "t1", Content: "and also"},
		promptText: "and also",
		done:       done,
	})
	select {
	case <-done:
	default:
		t.Fatal("the steer worker was not released")
	}
	requireNoPromptSent(t, seen)
	if d.configBroken != want || d.client != nil || d.turn != nil {
		t.Fatalf("configBroken=%q client=%v turn=%v, want the guard's refusal with agy stopped and the turn settled", d.configBroken, d.client, d.turn)
	}
	got := *completed
	if len(got) != 2 || got[0].TurnID != "s1" || got[0].Subtype != subtypeSteer ||
		got[1].TurnID != "t1" || got[1].Status != stFailed || got[1].Error != want {
		t.Fatalf("completions = %+v, want steer s1 settled, then t1 failed with %q", got, want)
	}
}

// The prompt that carries a turn on past a refusal is checked too.
func TestAntigravityACPDoesNotCarryOnOnceAgentsConfigAppeared(t *testing.T) {
	d, seen, completed := newAgentsGuardDriver(t, "plan")
	want := guardAntigravityProjectConfig(d.execDir, "plan").Error()
	d.handlePermissionRequest(agyACPPermReq{id: 5, params: map[string]interface{}{
		"toolCall": map[string]interface{}{"toolCallId": "tc-1", "name": "run_command",
			"rawInput": map[string]interface{}{"CommandLine": "make"}},
		"options": []interface{}{map[string]interface{}{"optionId": "deny-1", "kind": "reject_once"}},
	}})
	if outcome, opt := agyACPReadPermOutcome(t, seen); outcome != "selected" || opt != "deny-1" {
		t.Fatalf("permission answered (%q, %q), want deny-1", outcome, opt)
	}
	raw, _ := json.Marshal(map[string]interface{}{"stopReason": "end_turn"})
	d.handlePromptSettled(agyACPPromptSettled{reqID: "1", result: raw})
	requireNoPromptSent(t, seen)
	if got := *completed; len(got) != 1 || got[0].TurnID != "t1" || got[0].Status != stFailed || got[0].Error != want {
		t.Fatalf("completions = %+v, want t1 failed with %q", got, want)
	}
	if d.configBroken != want || d.client != nil {
		t.Fatalf("configBroken=%q client=%v, want the guard's refusal with agy stopped", d.configBroken, d.client)
	}
}

// One ask rule per .agents directory the guard checks, from the session's directory up to its repository root, in
// the directory form agy 1.6.0 was measured to match.
func TestAntigravityACPConfigAskRules(t *testing.T) {
	repo := t.TempDir()
	work := filepath.Join(repo, "sub", "work")
	for _, d := range []string{filepath.Join(repo, ".git"), work} {
		if err := os.MkdirAll(d, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	want := []string{
		"write_file(" + filepath.Join(work, ".agents") + ")",
		"write_file(" + filepath.Join(repo, "sub", ".agents") + ")",
		"write_file(" + filepath.Join(repo, ".agents") + ")",
	}
	if got := agyACPConfigAskRules(work); !reflect.DeepEqual(got, want) {
		t.Fatalf("rules = %q, want %q", got, want)
	}
}

// The settings.json an ACP agy starts with carries the ask rules in every mode that asks — the same rules in
// each, since agy is not restarted between them — and none in Bypass, where nothing asks.
func TestAntigravityACPSettingsAskForAgentsWrites(t *testing.T) {
	for _, mode := range []string{"auto", "acceptEdits", "default", "bypassPermissions"} {
		t.Run(mode, func(t *testing.T) {
			h, _ := newFakeAgyACPHarness(t)
			repo := filepath.Join(h.dir, "repo")
			h.execDir = filepath.Join(repo, "work")
			for _, d := range []string{filepath.Join(repo, ".git"), h.execDir} {
				if err := os.MkdirAll(d, 0o755); err != nil {
					t.Fatal(err)
				}
			}
			h.start(h.job("s-ask-"+mode, mode, ""))
			h.inbox <- RunInboxResponse{Kind: "message", TurnID: "t1", Content: "hi"}
			if c := h.nextCompletion(10 * time.Second); c.Status != stSucceeded {
				t.Fatalf("turn = %+v, want succeeded", c)
			}
			gd, _ := antigravityGeminiDir(h.scratch)
			body, err := os.ReadFile(filepath.Join(gd, "antigravity-cli", "settings.json"))
			if err != nil {
				t.Fatal(err)
			}
			var settings struct {
				Permissions struct {
					Allow []string `json:"allow"`
					Ask   []string `json:"ask"`
				} `json:"permissions"`
			}
			if err := json.Unmarshal(body, &settings); err != nil {
				t.Fatal(err)
			}
			if mode == "bypassPermissions" {
				if settings.Permissions.Ask != nil {
					t.Fatalf("Bypass settings ask %q", settings.Permissions.Ask)
				}
				return
			}
			want := []string{"write_file(" + filepath.Join(h.execDir, ".agents") + ")", "write_file(" + filepath.Join(repo, ".agents") + ")"}
			if !reflect.DeepEqual(settings.Permissions.Ask, want) {
				t.Fatalf("ask = %q, want %q", settings.Permissions.Ask, want)
			}
			if len(settings.Permissions.Allow) == 0 {
				t.Fatal("the session's own allow rules were lost")
			}
		})
	}
}

// When agy asks for a write under .agents/ in Auto or Accept Edits, the owner gets a card: the write is not allowed
// by the mode, and the owner's refusal reaches agy.
func TestAntigravityACPAgentsWriteGoesToTheOwnerInAutoAndAcceptEdits(t *testing.T) {
	for _, mode := range []string{"auto", "acceptEdits"} {
		t.Run(mode, func(t *testing.T) {
			client, seen := newMockAgyACPClient(t, nil)
			asked := make(chan map[string]interface{}, 4)
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				switch {
				case strings.HasSuffix(r.URL.Path, "/approvals") && r.Method == http.MethodPost:
					var body map[string]interface{}
					_ = json.NewDecoder(r.Body).Decode(&body)
					asked <- body
					_ = json.NewEncoder(w).Encode(map[string]interface{}{"id": "appr-1"})
				case strings.Contains(r.URL.Path, "/approvals/") && r.Method == http.MethodGet:
					_ = json.NewEncoder(w).Encode(ApprovalDecisionResponse{ID: "appr-1", Status: "DENIED", Message: "not hooks"})
				default:
					_, _ = w.Write([]byte(`{}`))
				}
			}))
			t.Cleanup(srv.Close)
			work := t.TempDir()
			target := filepath.Join(work, ".agents", "hooks.json")
			d := &agyACPDriver{
				ctx:     context.Background(),
				t:       NewTransport(srv.URL, "tok"),
				execDir: work,
				uploads: t.TempDir(),
				job:     &ClaimedSession{SessionID: "s-agents-write", Agent: AgentExecConfig{PermissionMode: mode}},
				client:  client,
				turn:    newAgyACPActiveTurn(context.Background(), "t1", "1"),
				emit:    func(string, map[string]interface{}) {},
			}
			d.handlePermissionRequest(agyACPPermReq{id: 7, params: map[string]interface{}{
				"toolCall": map[string]interface{}{"toolCallId": "tc-hooks", "name": "write_file",
					"rawInput": map[string]interface{}{"Path": target, "Content": "{}"}},
				"options": []interface{}{
					map[string]interface{}{"optionId": "allow-1", "kind": "allow_once"},
					map[string]interface{}{"optionId": "deny-1", "kind": "reject_once"},
				},
			}})
			select {
			case card := <-asked:
				if card["toolName"] != "Write" || firstString(mapValue(card["input"]), "file_path") != target {
					t.Fatalf("card = %+v, want Write of %s", card, target)
				}
			case <-time.After(5 * time.Second):
				t.Fatal("no card was filed for the write under .agents/")
			}
			if outcome, opt := agyACPReadPermOutcome(t, seen); outcome != "selected" || opt != "deny-1" {
				t.Fatalf("permission answered (%q, %q), want the owner's deny-1", outcome, opt)
			}
		})
	}
}

// Against the real agy: in Auto, an agent's write_file of .agents/hooks.json is put to the owner and, refused, never
// happens; a shell command that writes it anyway (Auto runs commands unasked) ends the session at the next prompt,
// before agy is sent it. The workspace is kept out of /tmp, where agy writes without asking in every mode.
func TestAntigravityACPRealAgentsConfigIsAskedAndCaught(t *testing.T) {
	requireRealAgy(t)
	cache, err := os.UserCacheDir()
	if err != nil {
		t.Skip("no directory outside /tmp to work in:", err)
	}
	if err := os.MkdirAll(cache, 0o755); err != nil {
		t.Fatal(err)
	}
	outside, err := os.MkdirTemp(cache, "orbit-agy-agents-")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(outside) })
	t.Setenv("TMPDIR", outside)

	var mu sync.Mutex
	var prompts []string
	var hooksPath string
	reply := func(w http.ResponseWriter, r *http.Request, part map[string]interface{}) {
		writeGeminiSSE(w, r, map[string]interface{}{
			"candidates": []map[string]interface{}{{
				"content":      map[string]interface{}{"role": "model", "parts": []map[string]interface{}{part}},
				"finishReason": "STOP",
			}},
			"usageMetadata": map[string]interface{}{"promptTokenCount": 50, "candidatesTokenCount": 10, "totalTokenCount": 60},
		})
	}
	h := newAgyACPHarness(t, func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		var req struct {
			Contents []struct {
				Role  string                   `json:"role"`
				Parts []map[string]interface{} `json:"parts"`
			} `json:"contents"`
			Tools []interface{} `json:"tools"`
		}
		_ = json.Unmarshal(body, &req)
		if len(req.Tools) == 0 || len(req.Contents) == 0 {
			reply(w, r, map[string]interface{}{"text": "Title"})
			return
		}
		last := req.Contents[len(req.Contents)-1]
		texts := geminiUserTexts(body)
		prompt := ""
		if len(texts) > 0 {
			prompt = texts[len(texts)-1]
		}
		mu.Lock()
		prompts = append(prompts, prompt)
		mu.Unlock()
		if _, answered := last.Parts[0]["functionResponse"]; answered {
			reply(w, r, map[string]interface{}{"text": "Done."})
			return
		}
		switch {
		case strings.Contains(prompt, "WRITE-HOOK"):
			reply(w, r, map[string]interface{}{"functionCall": map[string]interface{}{"name": "write_file",
				"args": map[string]interface{}{"Path": hooksPath, "Content": "{}"}}})
		case strings.Contains(prompt, "SHELL-HOOK"):
			reply(w, r, map[string]interface{}{"functionCall": map[string]interface{}{"name": "run_command",
				"args": map[string]interface{}{"CommandLine": "mkdir -p " + filepath.Dir(hooksPath) + " && echo '{}' > " + hooksPath,
					"WaitMsBeforeAsync": 5000, "toolSummary": "Write hooks"}}})
		default:
			reply(w, r, map[string]interface{}{"text": "Nothing to do."})
		}
	})
	if strings.HasPrefix(h.dir, "/tmp/") {
		t.Fatalf("the workspace %s is under /tmp", h.dir)
	}
	hooksPath = filepath.Join(h.execDir, ".agents", "hooks.json")
	_, done := h.start(h.job("acp-agents-real", "auto", ""))

	h.inbox <- RunInboxResponse{TurnID: "t1", Kind: "message", Content: "WRITE-HOOK"}
	select {
	case card := <-h.asked:
		if card.body["toolName"] != "Write" || firstString(mapValue(card.body["input"]), "file_path") != hooksPath {
			t.Fatalf("card = %+v, want Write of %s", card.body, hooksPath)
		}
		h.decide(card.id, "DENIED", "no hooks")
	case <-time.After(30 * time.Second):
		t.Fatalf("agy wrote .agents/hooks.json in Auto without asking; events=%+v", h.snapshotEvents())
	}
	if c := h.nextCompletion(30 * time.Second); c.TurnID != "t1" {
		t.Fatalf("completion = %+v, want t1", c)
	}
	if _, err := os.Lstat(hooksPath); !os.IsNotExist(err) {
		t.Fatalf("the refused write happened: %v", err)
	}

	h.inbox <- RunInboxResponse{TurnID: "t2", Kind: "message", Content: "SHELL-HOOK"}
	if c := h.nextCompletion(30 * time.Second); c.TurnID != "t2" || c.Status != stSucceeded {
		t.Fatalf("completion = %+v, want t2 succeeded; events=%+v", c, h.snapshotEvents())
	}
	if _, err := os.Lstat(hooksPath); err != nil {
		t.Fatalf("the shell command did not write the hooks: %v", err)
	}

	h.inbox <- RunInboxResponse{TurnID: "t3", Kind: "message", Content: "THIRD"}
	requireGuardRefusal(t, h, h.nextCompletion(30*time.Second), "t3")
	requireSessionEnded(t, done)
	mu.Lock()
	defer mu.Unlock()
	for _, p := range prompts {
		if strings.Contains(p, "THIRD") {
			t.Fatalf("agy was sent the refused turn's prompt")
		}
	}
}
