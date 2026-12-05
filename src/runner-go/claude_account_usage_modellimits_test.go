package main

import "testing"

// The per-account router (a SubAgent for Fable goes to the account with room) reads each account's
// Fable/Opus weekly limit from the heartbeat, including an account no session is running on.
func TestClaudeAccountSnapshotCarriesModelLimitsForSlotWithoutSession(t *testing.T) {
	u := newClaudeAccountUsage()
	u.def.store(&PlanUsage{Provider: providerClaude})
	u.mu.Lock()
	u.slot("acct-b").probe.store(&PlanUsage{
		Provider: providerClaude,
		ModelLimits: []PlanUsageModelLimit{
			{Model: "Fable", Utilization: 20, ResetsAt: "2026-12-10T00:00:00+00:00", Active: true},
		},
	})
	// A slot never read stays out of the report: the server reads it as unknown.
	u.slot("acct-unread")
	u.mu.Unlock()

	snap := u.snapshot()
	if snap == nil {
		t.Fatal("snapshot = nil")
	}
	got := snap.Accounts["acct-b"]
	if got == nil || len(got.ModelLimits) != 1 || got.ModelLimits[0].Model != "Fable" || got.ModelLimits[0].Utilization != 20 {
		t.Fatalf("Accounts[acct-b] = %+v", got)
	}
	if _, ok := snap.Accounts["acct-unread"]; ok {
		t.Fatalf("an unread slot was reported: %+v", snap.Accounts)
	}
}
