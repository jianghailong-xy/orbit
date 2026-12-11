package main

import (
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// A sign-in from the web that lands while the five-minute probe is mid-run. That run asked the CLI
// before the credentials were written, so the refresh the sign-in asks for has to happen after it:
// a TryLock dropped it, and the Providers page called the engine signed out — under a card saying
// the runner was ready — until the next tick, long after the page had stopped waiting.
func TestEngineProbeRefreshAskedMidRunProbesAgain(t *testing.T) {
	var authMu sync.Mutex
	auth := "no"
	var probes atomic.Int32
	inFirstProbe := make(chan struct{})
	release := make(chan struct{})
	p := &engineHealthProbe{probe: func() []EngineHealthReport {
		authMu.Lock()
		answer := auth
		authMu.Unlock()
		if probes.Add(1) == 1 {
			close(inFirstProbe)
			<-release
		}
		return []EngineHealthReport{{Engine: providerClaude, Installed: true, Auth: answer}}
	}}

	timerRun := make(chan struct{})
	go func() {
		defer close(timerRun)
		p.refresh()
	}()
	<-inFirstProbe

	// The sign-in lands, and asks for its refresh while the timer's is still out.
	authMu.Lock()
	auth = "yes"
	authMu.Unlock()
	signInRun := make(chan struct{})
	go func() {
		defer close(signInRun)
		p.refresh()
	}()
	select {
	case <-signInRun:
		t.Fatal("the sign-in's refresh returned while the probe in flight still held the old answer")
	case <-time.After(100 * time.Millisecond):
	}

	close(release)
	for _, done := range []chan struct{}{timerRun, signInRun} {
		select {
		case <-done:
		case <-time.After(5 * time.Second):
			t.Fatal("a refresh never finished")
		}
	}
	if n := probes.Load(); n != 2 {
		t.Fatalf("probed %d time(s), want 2 — the timer's run and the sign-in's after it", n)
	}
	if got := p.snapshotNow(); len(got) != 1 || got[0].Auth != "yes" {
		t.Fatalf("snapshot = %+v, want Claude Code signed in", got)
	}
}

// A transient CLI timeout returning "unknown" must not erase a previously known conclusive
// "no" (or "yes") on the engine or its added accounts, while a conclusive answer or uninstall
// still replaces it immediately.
func TestEngineProbePreservesConclusiveAuthOverUnknown(t *testing.T) {
	step := 0
	p := &engineHealthProbe{
		probe: func() []EngineHealthReport {
			step++
			switch step {
			case 1:
				return []EngineHealthReport{{
					Engine: providerClaude, Installed: true, Auth: "no",
					Accounts: []EngineAccountReport{
						{ID: "default", Auth: "no"},
						{ID: "acct-b", Auth: "yes"},
					},
				}}
			case 2:
				return []EngineHealthReport{{
					Engine: providerClaude, Installed: true, Auth: "unknown",
					Accounts: []EngineAccountReport{
						{ID: "default", Auth: "unknown"},
						{ID: "acct-b", Auth: "unknown"},
					},
				}}
			case 3:
				return []EngineHealthReport{{
					Engine: providerClaude, Installed: true, Auth: "yes",
					Accounts: []EngineAccountReport{
						{ID: "default", Auth: "yes"},
						{ID: "acct-b", Auth: "no"},
					},
				}}
			default:
				return []EngineHealthReport{{Engine: providerClaude, Installed: false, Auth: "unknown"}}
			}
		},
		probeOne: func(engine string) []EngineHealthReport {
			return []EngineHealthReport{{
				Engine: engine, Installed: true, Auth: "unknown",
				Accounts: []EngineAccountReport{
					{ID: "default", Auth: "unknown"},
					{ID: "acct-b", Auth: "unknown"},
				},
			}}
		},
	}

	p.refresh()
	p.refresh() // transient unknown must keep default=no and acct-b=yes
	got := p.snapshotNow()
	if len(got) != 1 || got[0].Auth != "no" || got[0].Accounts[0].Auth != "no" || got[0].Accounts[1].Auth != "yes" {
		t.Fatalf("after transient unknown: snapshot = %+v, want auth=no, default=no, acct-b=yes", got)
	}

	p.refreshEngine(providerClaude) // single-engine transient unknown preserves too
	got = p.snapshotNow()
	if len(got) != 1 || got[0].Auth != "no" || got[0].Accounts[0].Auth != "no" || got[0].Accounts[1].Auth != "yes" {
		t.Fatalf("after refreshEngine unknown: snapshot = %+v, want auth=no, default=no, acct-b=yes", got)
	}

	p.refresh() // conclusive flip updates immediately
	got = p.snapshotNow()
	if len(got) != 1 || got[0].Auth != "yes" || got[0].Accounts[0].Auth != "yes" || got[0].Accounts[1].Auth != "no" {
		t.Fatalf("after conclusive flip: snapshot = %+v, want auth=yes, default=yes, acct-b=no", got)
	}

	p.refresh() // uninstalled clears carried-over auth
	got = p.snapshotNow()
	if len(got) != 1 || got[0].Installed || got[0].Auth != "unknown" {
		t.Fatalf("after uninstall: snapshot = %+v, want installed=false, auth=unknown", got)
	}
}
