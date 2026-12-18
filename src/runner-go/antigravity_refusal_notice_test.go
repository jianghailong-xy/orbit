package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

// agyChildRig runs one Antigravity SubAgent against a scripted agy and a control plane that answers its one card.
type agyChildRig struct {
	mu     sync.Mutex
	cards  []map[string]interface{}
	events []agyChildEvent
	// parentMode is the parent's when it is not the child's.
	parentMode string
	fake       string
	cwd        string
}

type agyChildEvent struct {
	kind    string
	payload map[string]interface{}
}

func newAgyChildRig(t *testing.T) *agyChildRig {
	t.Helper()
	bin := t.TempDir()
	writeFakeBin(t, bin, agyExecutable, fakeAgyChild)
	t.Setenv("PATH", bin+string(os.PathListSeparator)+os.Getenv("PATH"))
	t.Setenv("ORBIT_HOME", t.TempDir())
	return &agyChildRig{fake: t.TempDir(), cwd: filepath.Join(t.TempDir(), "work")}
}

// run delegates one SubAgent in mode; a nil answer makes the control plane refuse the card.
func (r *agyChildRig) run(t *testing.T, mode string, readonly bool, records []AgyHookTrust, answer *ApprovalDecisionResponse) (ExecResult, error) {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		switch {
		case req.Method == "POST" && strings.HasSuffix(req.URL.Path, "/runner/sessions/s-parent/approvals") && answer != nil:
			var body map[string]interface{}
			_ = json.NewDecoder(req.Body).Decode(&body)
			r.mu.Lock()
			r.cards = append(r.cards, body)
			r.mu.Unlock()
			_, _ = w.Write([]byte(`{"id":"card-1"}`))
		case req.Method == "GET" && strings.Contains(req.URL.Path, "/approvals/card-1"):
			answer.ID = "card-1"
			_ = json.NewEncoder(w).Encode(answer)
		default:
			http.Error(w, "unexpected "+req.Method+" "+req.URL.Path, http.StatusBadRequest)
		}
	}))
	defer srv.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	exec := AgentExecConfig{Provider: providerAntigravity, PermissionMode: mode, Env: map[string]string{"AGY_FAKE_DIR": r.fake}}
	res, _, err := runAntigravityChild(withSubagentApprovals(ctx, "run1"), subagentChild{
		t: NewTransport(srv.URL, "runner-token"),
		parent: &ClaimedSession{SessionID: "s-parent", Provider: providerAntigravity, AgyHookTrust: records,
			Agent: AgentExecConfig{Provider: providerAntigravity, PermissionMode: firstNonEmpty(r.parentMode, mode)}},
		exec: exec, def: subagentDefinition{Name: "general", Readonly: readonly}, runID: "run1", description: "Fix the flaky test",
		cwd: r.cwd, scratch: t.TempDir(), stateDir: t.TempDir(), prompt: "go",
		emit: func(kind string, payload map[string]interface{}) {
			r.mu.Lock()
			r.events = append(r.events, agyChildEvent{kind, payload})
			r.mu.Unlock()
		},
	})
	return res, err
}

// notices are what the parent's owner reads: each event through the same rewrite the parent's stream applies.
func (r *agyChildRig) notices() []string {
	var out []string
	for _, ev := range r.events {
		if ev.kind != evSystem {
			continue
		}
		if payload, kept := rewriteSubagentEvent("run1", "toolu_delegate", ev.kind, ev.payload); kept {
			out = append(out, firstString(payload, "notice"))
		}
	}
	return out
}

func (r *agyChildRig) started(t *testing.T) bool {
	t.Helper()
	_, err := os.Stat(filepath.Join(r.fake, "argv"))
	return err == nil
}

// A delegated SubAgent in Auto meets the checkout's own hooks.json: the trust card is filed on the PARENT session,
// naming the run, and the SubAgent runs once the owner trusts the file.
func TestAntigravitySubagentAsksTheParentsOwnerToTrustTheHooks(t *testing.T) {
	r := newAgyChildRig(t)
	hooksPath, _, record := writeTrustableHooks(t, r.cwd)
	res, err := r.run(t, "auto", false, nil, &ApprovalDecisionResponse{Status: "ALLOWED", AgyHookTrust: &record})
	if err != nil || res.Status != stSucceeded || !r.started(t) {
		t.Fatalf("SubAgent = %+v, %v (agy started %v), want it run once the hooks are trusted", res, err, r.started(t))
	}
	if len(r.cards) != 1 || r.cards[0]["toolName"] != agyHookTrustToolName || r.cards[0]["subagentRunId"] != "run1" ||
		mapValue(r.cards[0]["input"])["path"] != hooksPath {
		t.Fatalf("cards = %+v, want one trust card for %s under the run", r.cards, hooksPath)
	}
	if got := r.notices(); len(got) != 0 {
		t.Fatalf("notices = %q, want none beside an answered card", got)
	}

	// With the record on the parent's claim nothing is asked.
	r.cards = nil
	if res, err := r.run(t, "auto", false, []AgyHookTrust{record}, &ApprovalDecisionResponse{Status: "DENIED"}); err != nil || res.Status != stSucceeded || len(r.cards) != 0 {
		t.Fatalf("SubAgent with the record = %+v, %v, cards %+v, want it run with no card", res, err, r.cards)
	}
}

// "Use Bypass for this session" starts the SubAgent in Bypass; a plain no fails it, and says nothing more to the
// owner who just said no.
func TestAntigravitySubagentTrustCardDeclined(t *testing.T) {
	r := newAgyChildRig(t)
	hooksPath, _, _ := writeTrustableHooks(t, r.cwd)
	res, err := r.run(t, "auto", false, nil, &ApprovalDecisionResponse{Status: "DENIED"})
	if err == nil || res.Status != stFailed || !strings.Contains(err.Error(), hooksPath+" defines hooks") || r.started(t) || len(r.notices()) != 0 {
		t.Fatalf("declined: %+v, %v, started %v, notices %q", res, err, r.started(t), r.notices())
	}
	res, err = r.run(t, "auto", false, nil, &ApprovalDecisionResponse{Status: "DENIED", UseBypass: true})
	if err != nil || res.Status != stSucceeded || !r.started(t) {
		t.Fatalf("Bypass: %+v, %v, want the SubAgent run", res, err)
	}
}

// Where no card applies, the parent's owner gets a line naming the file and the SubAgent: the modes whose questions
// agy or Orbit's hook answers, a read-only child, an MCP config, and a card that could not be filed.
func TestAntigravitySubagentRefusalIsANoticeOnTheParent(t *testing.T) {
	mcpConfig := func(t *testing.T, cwd string) string {
		path := filepath.Join(cwd, ".agents", "mcp_config.json")
		if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(`{"mcpServers":{}}`), 0o644); err != nil {
			t.Fatal(err)
		}
		return path
	}
	hooks := func(t *testing.T, cwd string) string {
		path, _, _ := writeTrustableHooks(t, cwd)
		return path
	}
	for _, c := range []struct {
		name, mode string
		parentMode string
		readonly   bool
		write      func(*testing.T, string) string
		says       string
	}{
		{"default", "default", "", false, hooks, "or switch this session to Bypass"},
		{"a stricter type under a Bypass parent", "default", "bypassPermissions", false, hooks, "this SubAgent's type runs with permission checks on"},
		{"read-only in Bypass", "bypassPermissions", "", true, hooks, "a read-only SubAgent cannot run beside it in any mode"},
		{"MCP config in Auto", "auto", "", false, mcpConfig, "defines MCP servers"},
		{"the card is refused", "auto", "", false, hooks, "or switch this session to Bypass"},
	} {
		t.Run(c.name, func(t *testing.T) {
			r := newAgyChildRig(t)
			r.parentMode = c.parentMode
			path := c.write(t, r.cwd)
			res, err := r.run(t, c.mode, c.readonly, nil, nil)
			if err == nil || res.Status != stFailed || r.started(t) {
				t.Fatalf("SubAgent = %+v, %v (started %v), want the guard's refusal", res, err, r.started(t))
			}
			got := r.notices()
			t.Logf("the parent's owner reads: %q", got)
			if len(got) != 1 || !strings.Contains(got[0], "The SubAgent “Fix the flaky test” didn't run") ||
				!strings.Contains(got[0], path) || !strings.Contains(got[0], c.says) {
				t.Fatalf("notices = %q, want one naming the SubAgent and %s, saying %q", got, path, c.says)
			}
		})
	}
}

// hooks.json changes under a SubAgent the owner's record let start: its next finished tool call stops it.
func TestAntigravitySubagentStopsWhenItsTrustedHooksChange(t *testing.T) {
	r := newAgyChildRig(t)
	hooksPath, _, record := writeTrustableHooks(t, r.cwd)
	bin := t.TempDir()
	writeFakeBin(t, bin, agyExecutable, strings.Replace(fakeAgyChild, "while IFS= read -r line; do",
		`while IFS= read -r line; do echo '{}' > "`+hooksPath+`"`, 1))
	t.Setenv("PATH", bin+string(os.PathListSeparator)+os.Getenv("PATH"))
	res, err := r.run(t, "auto", false, []AgyHookTrust{record}, nil)
	if err != nil || res.Status != stFailed || !strings.Contains(res.ErrorMsg, hooksPath) || len(r.notices()) != 1 {
		t.Fatalf("SubAgent = %+v, %v, notices %q, want it stopped with one notice", res, err, r.notices())
	}
}

// The error event of a session the guard refused says so, for the server to tell the session that created it.
func TestAntigravityACPMarksTheGuardsRefusal(t *testing.T) {
	marked := func(h *agyACPHarness) []string {
		var paths []string
		for _, ev := range h.snapshotEvents() {
			if ev.kind == evError {
				paths = append(paths, firstString(mapValue(ev.payload["agyConfigRefused"]), "path"))
			}
		}
		return paths
	}
	t.Run("at the start", func(t *testing.T) {
		h, _ := newFakeAgyACPHarness(t)
		writeTrustableHooks(t, h.execDir)
		mcp := filepath.Join(h.execDir, ".agents", "mcp_config.json")
		if err := os.Rename(filepath.Join(h.execDir, ".agents", "hooks.json"), mcp); err != nil {
			t.Fatal(err)
		}
		_, done := h.start(h.job("s-refused", "auto", ""))
		requireSessionEnded(t, done)
		if got := marked(h); len(got) != 1 || got[0] != mcp {
			t.Fatalf("marked errors = %q, want one for %s", got, mcp)
		}
	})
	t.Run("not on the owner's own no", func(t *testing.T) {
		h, _ := newFakeAgyACPHarness(t)
		writeTrustableHooks(t, h.execDir)
		h.start(h.job("s-declined", "auto", ""))
		h.inbox <- RunInboxResponse{Kind: "message", TurnID: "t1", Content: "hi"}
		h.answerTrust(h.nextCard(t).id, ApprovalDecisionResponse{Status: "DENIED"})
		if c := h.nextCompletion(10 * time.Second); c.Status != stFailed {
			t.Fatalf("turn = %+v, want it failed", c)
		}
		if got := marked(h); len(got) != 1 || got[0] != "" {
			t.Fatalf("marked errors = %q, want one unmarked", got)
		}
	})
}
