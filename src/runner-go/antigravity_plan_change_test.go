package main

import (
	"context"
	"reflect"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// A plan change is read off the /usage bucket set the engine probe already gathers. agy's Plans page
// says a free account refreshes its limit weekly, while Pro and Ultra refresh every five hours as
// well as weekly: a free reading therefore carries the weekly bucket alone (`gemini-weekly`), and a
// Pro reading adds the five-hour and third-party groups (`gemini-weekly`, `gemini-5h`, `3p-weekly`,
// `3p-5h`) — as the Pro account's /usage evidence in docs/evidence does. So the ids a plan reports
// are what changes when an account is upgraded or downgraded, while the remaining shares and reset
// times move within every plan.

func antigravityPlanBucket(id, window string, remaining float64, reset string) PlanUsageBucket {
	return PlanUsageBucket{ID: id, Window: window, RemainingFraction: remaining, ResetTime: reset}
}

func antigravityFreeBuckets(remaining float64) []PlanUsageBucket {
	return []PlanUsageBucket{antigravityPlanBucket("gemini-weekly", "weekly", remaining, "2026-12-16T00:00:00Z")}
}

func antigravityProBuckets(remaining float64, reset string) []PlanUsageBucket {
	return []PlanUsageBucket{
		antigravityPlanBucket("gemini-weekly", "weekly", remaining, reset),
		antigravityPlanBucket("gemini-5h", "5h", remaining, reset),
		antigravityPlanBucket("3p-weekly", "weekly", remaining, reset),
		antigravityPlanBucket("3p-5h", "5h", remaining, reset),
	}
}

func antigravityPlanReport(buckets ...PlanUsageBucket) EngineHealthReport {
	return EngineHealthReport{
		Engine: providerAntigravity, Installed: true, Auth: "yes",
		PlanUsage: &PlanUsage{Provider: providerAntigravity, Buckets: buckets},
	}
}

// The plan's bucket set is the signal: a change asks for one catalog refresh, an unchanged set asks
// for none however its shares or resets move, and the first reading after start is only a baseline.
func TestEngineProbeAsksForTheCatalogWhenAnAntigravityPlanChanges(t *testing.T) {
	empty := antigravityPlanReport()
	free := antigravityPlanReport(antigravityFreeBuckets(1)...)
	pro := antigravityPlanReport(antigravityProBuckets(0.9, "2026-12-16T00:00:00Z")...)
	proLower := antigravityPlanReport(antigravityProBuckets(0.1, "2026-12-16T00:00:00Z")...)
	proLaterReset := antigravityPlanReport(antigravityProBuckets(0.9, "2026-12-18T00:00:00Z")...)
	ultra := antigravityPlanReport(append(antigravityProBuckets(0.9, "2026-12-16T00:00:00Z"),
		antigravityPlanBucket("gemini-argon-wtu-weekly", "weekly", 1, "2026-12-16T00:00:00Z"))...)

	defaultWorkAccount := func(buckets []PlanUsageBucket) EngineHealthReport {
		r := antigravityPlanReport(antigravityProBuckets(0.9, "2026-12-16T00:00:00Z")...)
		r.PlanUsage.Accounts = map[string]*PlanUsage{
			"work": {Provider: providerAntigravity, Buckets: buckets},
		}
		return r
	}
	accountsFree := defaultWorkAccount(antigravityFreeBuckets(1))
	accountsPro := defaultWorkAccount(antigravityProBuckets(0.9, "2026-12-16T00:00:00Z"))

	for _, tc := range []struct {
		name   string
		probes [][]EngineHealthReport
		want   int
	}{
		{"free, then Pro", [][]EngineHealthReport{{free}, {pro}}, 1},
		{"Pro, then free", [][]EngineHealthReport{{pro}, {free}}, 1},
		{"the same plan with a smaller remaining share", [][]EngineHealthReport{{pro}, {proLower}}, 0},
		{"the same plan with a later reset", [][]EngineHealthReport{{pro}, {proLaterReset}}, 0},
		{"the first reading after start", [][]EngineHealthReport{{pro}}, 0},
		{"the first reading and an unchanged one", [][]EngineHealthReport{{pro}, {pro}}, 0},
		{"no buckets before the first Pro reading", [][]EngineHealthReport{{empty}, {pro}}, 0},
		{"an empty reading between two Pro readings", [][]EngineHealthReport{{pro}, {empty}, {pro}}, 0},
		{"two plan changes", [][]EngineHealthReport{{free}, {pro}, {proLower}, {ultra}}, 2},
		{"a second account changes plan", [][]EngineHealthReport{{accountsFree}, {accountsPro}}, 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var next int
			var refreshed int
			p := &engineHealthProbe{
				probe: func() []EngineHealthReport {
					reports := tc.probes[next]
					next++
					return reports
				},
				onPlanChange: func() { refreshed++ },
			}
			for range tc.probes {
				p.refresh()
			}
			if refreshed != tc.want {
				t.Fatalf("asked for the catalog %d time(s), want %d", refreshed, tc.want)
			}
		})
	}
}

// End to end, wired the way runLoop wires it: the plan hook starts the same coalescing refresh the
// hourly timer does, so an upgraded account's new models reach the catalog at once.
func TestAPlanChangePublishesTheNewModelsAtOnce(t *testing.T) {
	freeModels := []ModelInfo{{Value: "gemini-4-hydrogen", Label: "Gemini 4 Hydrogen"}}
	proModels := []ModelInfo{
		{Value: "gemini-4-neon", Label: "Gemini 4 Neon"},
		{Value: "gemini-4-hydrogen", Label: "Gemini 4 Hydrogen"},
	}

	var planMu sync.Mutex
	plan := antigravityFreeBuckets(1)
	health := &engineHealthProbe{probe: func() []EngineHealthReport {
		planMu.Lock()
		defer planMu.Unlock()
		return []EngineHealthReport{antigravityPlanReport(plan...)}
	}}
	agy := &fakeCatalogCLI{models: freeModels}
	runtimes := []catalogRuntime{agy.runtime(providerAntigravity)}

	var log catalogLog
	var catalogMu sync.Mutex
	var catalog *ModelCatalog
	published := make(chan *ModelCatalog, 8)
	var runs int32
	refreshModelCatalog := coalescingRefresh(func() {
		atomic.AddInt32(&runs, 1)
		next, signedOut := readModelCatalog(context.Background(), runtimes, health.signedOut, log.logf)
		catalogMu.Lock()
		catalog = mergeModelCatalog(catalog, next, signedOut)
		out := catalog
		catalogMu.Unlock()
		published <- out
	})
	health.onPlanChange = func() { go refreshModelCatalog() }

	health.refresh()
	refreshModelCatalog()
	if got := <-published; got == nil || !reflect.DeepEqual(got.Antigravity, freeModels) {
		t.Fatalf("catalog = %+v, want the free list", got)
	}

	// The owner upgrades the account. Its /usage now reports the Pro bucket set, which is what the
	// next five-minute engine probe reads; the models follow from the same plan.
	agy.answer(proModels, nil)
	planMu.Lock()
	plan = antigravityProBuckets(0.9, "2026-12-16T00:00:00Z")
	planMu.Unlock()
	health.refresh()

	select {
	case got := <-published:
		if !reflect.DeepEqual(got.Antigravity, proModels) {
			t.Fatalf("catalog = %+v, want the Pro list", got)
		}
	case <-time.After(30 * time.Second):
		t.Fatal("the plan changed and the catalog was never refreshed")
	}
	if got := atomic.LoadInt32(&runs); got != 2 {
		t.Fatalf("catalog refreshes = %d, want 2: the startup one and the plan change's", got)
	}
}
