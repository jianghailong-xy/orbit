package main

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
	"time"
)

// bg_run's receipt says what the gate did, through the wiring a real session uses: a DeepSeek Harness claim in Auto,
// the session's own job service (startSessionBgJobService), the socket and token the engine's `orbit mcp` is spawned
// with (dshOrbitMCPEnv), and the receipt that `orbit mcp` answers the call with.
//
// Found live on 2026-12-14: a DSH Auto session's `docker run --rm alpine echo probe` started at once, and its receipt
// said approval not_required, so it read as a job the gate never asked about. The gate had asked. The server answered
// the card itself from the workspace's standing rule `Bash(docker run:*)`, as it does by design. The receipt took its
// approval from the catalog and never from the gate: it said not_required for that job, and for one still waiting.
//
// Since 2026-12-16 DeepSeek Harness's Auto starts every job unasked, as Claude Code's does, so the same session is
// switched to Default for the jobs a card is filed for.
func TestBgRunReceiptSaysWhatTheGateDidInADshAutoSession(t *testing.T) {
	// The socket lives under ORBIT_HOME, and a unix socket path has to stay short.
	home, err := os.MkdirTemp("", "bgrcpt")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.RemoveAll(home) })
	t.Setenv("ORBIT_HOME", home)
	// A docker that only says it ran: an allowed job really starts.
	bin := filepath.Join(home, "bin")
	if err := os.MkdirAll(bin, 0o755); err != nil {
		t.Fatal(err)
	}
	writeFakeBin(t, bin, "docker", `echo fake docker "$@"`)
	t.Setenv("PATH", bin+string(os.PathListSeparator)+os.Getenv("PATH"))

	cards := newGateCards(t)
	cards.answers = func(command string) *ApprovalDecisionResponse {
		switch command {
		case "docker run --rm alpine echo probe":
			return &ApprovalDecisionResponse{Status: "ALLOWED", StandingGrant: true,
				Message: "Allowed automatically — this workspace has a standing grant for this call."}
		case "docker rm -f probe":
			return &ApprovalDecisionResponse{Status: "DENIED", DecidedByID: "owner-1"}
		}
		return nil
	}

	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	bg := newBgTailer(ctx, func(string, map[string]interface{}) {}, nil)
	t.Cleanup(bg.stopAll)
	work := filepath.Join(home, "work")
	if err := os.MkdirAll(work, 0o755); err != nil {
		t.Fatal(err)
	}
	job := &ClaimedSession{
		SessionID:   "sess-dsh-auto-receipt",
		SessionUUID: "22222222-2222-4222-8222-222222222222",
		Provider:    providerDsh,
		Agent:       AgentExecConfig{Provider: providerDsh, Model: "deepseek-v4-flash", PermissionMode: "auto"},
	}
	syncJobProvider(job)
	stop, err := startSessionBgJobService(ctx, NewTransport(cards.srv.URL, "runner-token"), bg, job, work, filepath.Join(home, "scratch"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(stop)
	// `orbit mcp` as DSH spawns it: the socket and token come from the env the engine declares for it.
	for _, pair := range dshOrbitMCPEnv(job) {
		if name := pair["name"]; name == envBgSocket || name == envBgToken {
			t.Setenv(name, pair["value"])
		}
	}
	s := &mcpServer{t: NewTransport(cards.srv.URL, "tok"), sessionID: job.SessionID}
	bgRun := func(command string) toolReceipt {
		t.Helper()
		res := s.invokeTool("bg_run", map[string]interface{}{"command": command, "kind": bgKindJob})
		r, ok := res["structuredContent"].(toolReceipt)
		if !ok {
			t.Fatalf("bg_run %q answered with no receipt: %#v", command, res)
		}
		return r
	}

	// Read from the receipt's JSON, as an agent reads it.
	standingGrant := func(r toolReceipt) bool {
		var approval map[string]interface{}
		raw, _ := json.Marshal(r.Approval)
		_ = json.Unmarshal(raw, &approval)
		return approval["standingGrant"] == true
	}

	// Routine work starts with no card, the one case that is not_required.
	r := bgRun("git log --oneline -3")
	if !r.OK || r.Approval.Required || r.Approval.Outcome != approvalOutcomeNotRequired || len(cards.cards()) != 0 {
		t.Fatalf("a routine job's receipt = %+v (approval %+v), cards %v", r, r.Approval, cards.cards())
	}

	// So does a container in Auto, as on Claude Code.
	r = bgRun("docker run --rm alpine echo unasked")
	if !r.OK || r.Approval.Required || r.Approval.Outcome != approvalOutcomeNotRequired || len(cards.cards()) != 0 {
		t.Fatalf("a container job's receipt in Auto = %+v (approval %+v), cards %v", r, r.Approval, cards.cards())
	}

	// A mode that asks: the rest are filed as cards.
	job.notePermissionMode("default")

	// A card the owner's standing rule answered starts the job at once, and the receipt says it was asked and how.
	r = bgRun("docker run --rm alpine echo probe")
	if len(cards.cards()) != 1 {
		t.Fatalf("docker run filed %d cards, want 1", len(cards.cards()))
	}
	if !r.OK || !r.Approval.Required || r.Approval.Outcome != approvalOutcomeApproved || !standingGrant(r) ||
		r.Approval.Decision != "ALLOWED" || r.Approval.Card != bgGateCardToolName {
		t.Fatalf("a job a standing rule allowed: receipt approval = %+v", r.Approval)
	}

	// A card nobody has answered yet: the job waits, and the receipt says the card is pending.
	old := bgGateInlineWait
	bgGateInlineWait = 0
	t.Cleanup(func() { bgGateInlineWait = old })
	r = bgRun("docker pull alpine:latest")
	awaitCondition(t, 10*time.Second, "docker pull filed no card", func() bool { return len(cards.cards()) == 2 })
	if !r.Approval.Required || r.Approval.Outcome != approvalOutcomePending || standingGrant(r) {
		t.Fatalf("a job waiting for its card: receipt approval = %+v (status %v)", r.Approval, r.Status)
	}
	bgGateInlineWait = old

	// A card the owner refused: the call fails, and the receipt says the card was declined.
	r = bgRun("docker rm -f probe")
	if r.OK || !r.Approval.Required || r.Approval.Outcome != approvalOutcomeDeclined {
		t.Fatalf("a refused job: receipt %+v (approval %+v)", r, r.Approval)
	}
}
