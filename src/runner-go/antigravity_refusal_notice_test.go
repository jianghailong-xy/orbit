//go:build linux || darwin

package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

// agyChildRig runs one Antigravity SubAgent against a scripted agy and a control plane that would answer a card.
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

// run delegates one SubAgent in mode; a nil answer makes the control plane refuse any card.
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

// The owner trusted this very hooks.json for the parent session, and the control plane would say yes to a card: the
// SubAgent still doesn't start, files no card, and its parent's owner gets a line saying the trust does not reach it.
func TestAntigravitySubagentNeverRunsWithTrustedHooks(t *testing.T) {
	for _, c := range []struct {
		mode     string
		readonly bool
	}{{"auto", false}, {"default", false}, {"acceptEdits", false}, {"auto", true}, {"bypassPermissions", true}} {
		t.Run(fmt.Sprintf("%s, read-only %v", c.mode, c.readonly), func(t *testing.T) {
			r := newAgyChildRig(t)
			hooksPath, _, record := writeTrustableHooks(t, r.cwd)
			res, err := r.run(t, c.mode, c.readonly, []AgyHookTrust{record}, &ApprovalDecisionResponse{Status: "ALLOWED", AgyHookTrust: &record})
			if err == nil || res.Status != stFailed || !strings.Contains(err.Error(), hooksPath+" defines hooks") || r.started(t) {
				t.Fatalf("SubAgent = %+v, %v (agy started %v), want the guard's refusal", res, err, r.started(t))
			}
			if len(r.cards) != 0 {
				t.Fatalf("cards = %+v, want none: a yes could not start the SubAgent", r.cards)
			}
			got := r.notices()
			if len(got) != 1 || !strings.Contains(got[0], hooksPath) || !strings.Contains(got[0], "Trusting this file covers sessions, not SubAgents.") {
				t.Fatalf("notices = %q, want one line saying the trust does not reach a SubAgent", got)
			}
		})
	}
}

// The parent's owner gets a line naming the file and the SubAgent, with the way out that applies to it.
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
		{"hooks in Auto", "auto", "", false, hooks, "or switch this session to Bypass"},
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
		if c := h.nextCompletion(10 * time.Second); c.Status != stFailed || c.FailureCode != failureCodeWorkDirUnusable {
			t.Fatalf("turn = %+v, want it failed with the refusal's code", c)
		}
		if got := marked(h); len(got) != 1 || got[0] != "" {
			t.Fatalf("marked errors = %q, want one unmarked", got)
		}
	})
}
