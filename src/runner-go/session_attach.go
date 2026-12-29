package main

import (
	"sort"
	"sync"
)

// Supervise by need (docs/design/runner-sync-at-scale.md §5.2, §5.3; session-attach/v1). The startup reclaim reads
// the sessions a supervisor is needed for, and the ones only this process knows need one (sessionsNeedingAHost), and
// nothing else: a dormant session has no supervisor here until the claim that brings it work, which takes on a
// session the pool does not hold as it takes on any. What brings a dormant session work and is not a claim — a Merge
// or a Commit on it, an end, a row set aside or claimed late — the control plane names in a full heartbeat reconcile's
// attachSessionIds, on every one until a beat names the session supervised. The heartbeat goroutine keeps the names
// here (sessionAttachments), and the claim loop attaches them where the other reconciliations run, under their gates:
// it reads their rows by id and takes them over by reclaimSessions' rules (reclaimNamedSessions). Their starts run
// in the background (startAttached): on 2026-12-29 the starts of 200 attached sessions, a checkout each, held the
// claim loop for 17 minutes with 19 sessions queued and 20 slots free.

// sessionsNeedingAHost are the sessions only this process knows need a supervisor now (design §3): those with jobs
// adopted across a self-update (sessionPool.hostless), and those whose spool holds what an earlier process left
// (linkEvents.spooledSessions). Each once, in ascending order of its UUID; an id that names no session is left out, so
// that one stray name cannot have the whole reclaim refused.
func sessionsNeedingAHost(pool *sessionPool, t *Transport) []string {
	ids := pool.adoptedJobSessions()
	if streams := t.eventStreams(); streams != nil {
		ids = append(ids, streams.spooledSessions()...)
	}
	seen := make(map[string]bool, len(ids))
	var out []string
	for _, id := range ids {
		key := decodeSessionID(id)
		if !uuidRE.MatchString(key) || seen[key] {
			continue
		}
		seen[key] = true
		out = append(out, key)
	}
	sort.Strings(out)
	return out
}

// sessionAttachments are the sessions heartbeat answers named to attach (HeartbeatResponse.AttachSessionIDs), kept
// until the claim loop takes them. Names come again on every full reconcile while they are needed, so a set: one named
// twice before the claim loop gets to it is attached once, and one the claim loop finds supervised by then is passed
// over by reclaimSessions' rules.
type sessionAttachments struct {
	mu  sync.Mutex
	ids map[string]bool
}

// add keeps ids, and reports whether any of them was not kept already.
func (a *sessionAttachments) add(ids []string) bool {
	a.mu.Lock()
	defer a.mu.Unlock()
	added := false
	for _, id := range ids {
		if id == "" || a.ids[id] {
			continue
		}
		if a.ids == nil {
			a.ids = map[string]bool{}
		}
		a.ids[id] = true
		added = true
	}
	return added
}

// waiting reports whether any session is kept.
func (a *sessionAttachments) waiting() bool {
	a.mu.Lock()
	defer a.mu.Unlock()
	return len(a.ids) > 0
}

// take is every session kept, in ascending order, and keeps none.
func (a *sessionAttachments) take() []string {
	a.mu.Lock()
	defer a.mu.Unlock()
	ids := make([]string, 0, len(a.ids))
	for id := range a.ids {
		ids = append(ids, id)
	}
	a.ids = nil
	sort.Strings(ids)
	return ids
}

// startAttached starts the sessions an attach took over in the background, as the startup reclaim's are started
// (reclaimStarter): cold ones on reclaimStartWorkers workers, active ones one at a time once admit lets them, each
// fence down when its own start ends. A claim for one of them settles it first. onDone runs once all have ended.
func startAttached(pool *sessionPool, recovered []reclaimedStart, start func(reclaimedStart), admit func(), onStarted func(string), onDone func()) *reclaimStarter {
	starter := newReclaimStarter(pool, recovered, nil, start)
	starter.admit = admit
	starter.onStarted = onStarted
	starter.run(reclaimStartWorkers, onDone)
	return starter
}
