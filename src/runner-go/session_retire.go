package main

import (
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"
)

// A cold supervisor retires (docs/design/runner-sync-at-scale.md §5.4). A supervisor whose engine was evicted stays
// registered cold for its next claim, so without this a long-lived runner drifts back to supervising every session it
// ever ran. One that has been cold for supervisorRetireAfter, that nothing the runner can see needs (no job, SubAgent,
// workflow, approval reader or held event: design §3, as far as this process knows it), and that no claim in flight
// may be about to wake, is detached the way a takeover detaches it (detachExpectedForTakeover's no-finalize detach),
// without the server asking. The session leaves the supervised set and stays open, its lease with this process; its
// next message is a claim, which takes it on as it takes on any session the pool does not hold (startSession).

// supervisorRetireAfterDefault is how long a supervisor stays cold before it retires when the runner's config does
// not say (RunnerConfig.SupervisorRetireAfter). 30 minutes is the design's proposal, and the owner has not settled it
// (§10.2 question 3): shorter saves memory, longer avoids rebuilding a supervisor (about 6 ms and a checkout that is
// usually still on disk) for a session spoken to every half hour.
const supervisorRetireAfterDefault = 30 * time.Minute

// supervisorRetireCheckInterval is how often the claim loop looks for supervisors to retire.
const supervisorRetireCheckInterval = time.Minute

// coldLocked: no engine, no turn and no claim: nothing in this supervisor is at work or about to be.
func coldLocked(s *liveSession) bool {
	return !s.resident && !s.active && !s.permitPending && !s.returningSlot && !s.completingTurn &&
		!s.selfDrivenTurn && !s.detaching
}

// noteColdLocked keeps s.coldSince: the moment s went cold, zero while it is not.
func (p *sessionPool) noteColdLocked(s *liveSession) {
	switch {
	case !coldLocked(s):
		s.coldSince = time.Time{}
	case s.coldSince.IsZero():
		s.coldSince = p.clock.Now()
	}
}

// neededLocked reports whether the pool knows of something this session's supervisor hosts or guards: a background
// job (hosted, or adopted and waiting for a host), a SubAgent or workflow, a reclaim's start still to come, a Merge or
// Commit running in its checkout, or a takeover holding its fence.
func (p *sessionPool) neededLocked(s *liveSession) bool {
	if len(p.bgJobs[s.id]) > 0 || len(p.hostless[s.id]) > 0 || subagentRunningLocked(s) || p.reclaiming[s.id] {
		return true
	}
	op := p.worktreeOps[s.id]
	return op != nil && (op.running || op.takeovers > 0)
}

// setClaimInFlight says whether a claim's answer is still to be taken on (claimInFlight).
func (p *sessionPool) setClaimInFlight(on bool) {
	p.mu.Lock()
	p.claimInFlight = on
	p.mu.Unlock()
}

// retiresLocked: s has been cold for after, and nothing the pool knows of needs it.
func (p *sessionPool) retiresLocked(s *liveSession, after time.Duration, now time.Time) bool {
	p.noteColdLocked(s)
	return !s.coldSince.IsZero() && !now.Before(s.coldSince.Add(after)) && !p.neededLocked(s)
}

// retireCold detaches every supervisor that has been cold for after and that nothing needs, and returns their
// sessions in ascending order, with how many supervisors the pool holds besides them. needed answers for what the pool does not hold (approval readers, held events); it is
// asked without p.mu. Nothing retires while a claim is in flight. The supervisors detach as a takeover's do: each ends
// without finalizing its session, and pool.finish takes it out of the pool and lowers its fence.
func (p *sessionPool) retireCold(after time.Duration, needed func(sessionID string) bool) (retired []string, left int) {
	p.mu.Lock()
	if p.claimInFlight {
		left = len(p.sessions)
		p.mu.Unlock()
		return nil, left
	}
	now := p.clock.Now()
	var candidates []*liveSession
	for _, s := range p.sessions {
		if p.retiresLocked(s, after, now) {
			candidates = append(candidates, s)
		}
	}
	left = len(p.sessions)
	p.mu.Unlock()
	if len(candidates) == 0 {
		return nil, left
	}
	free := candidates[:0]
	for _, s := range candidates {
		if needed == nil || !needed(s.id) {
			free = append(free, s)
		}
	}
	var cancels []func()
	p.mu.Lock()
	if !p.claimInFlight {
		for _, s := range free {
			// Asked again under the lock the detach is taken under: what needed was asked for can have changed it.
			if p.sessions[s.id] != s || !p.retiresLocked(s, after, now) {
				continue
			}
			_, cancel := p.startDetachLocked(s)
			if cancel != nil {
				cancels = append(cancels, cancel)
			}
			retired = append(retired, s.id)
		}
	}
	left = len(p.sessions) - len(retired)
	p.mu.Unlock()
	for _, cancel := range cancels {
		cancel()
	}
	sort.Strings(retired)
	return retired, left
}

// supervisorNeededOutsidePool is what retireCold asks of the rest of this process: whether one of its approval cards
// is being read here, or its event stream holds what the control plane has not stored yet, or its spool keeps a turn
// completion still to be sent.
func supervisorNeededOutsidePool(t *Transport) func(sessionID string) bool {
	return func(sessionID string) bool {
		if t.readsApproval(sessionID) {
			return true
		}
		streams := t.eventStreams()
		return streams != nil && streams.holds(sessionID)
	}
}

// holds reports whether the session's stream holds events the control plane has not stored, or its spool directory a
// turn completion it has not answered (turn_complete_journal.go).
func (e *linkEvents) holds(sessionID string) bool {
	if s := e.stream(sessionID); s != nil {
		if held, _ := s.holding(); held > 0 {
			return true
		}
	}
	entries, err := os.ReadDir(filepath.Join(e.spool.dir, spoolNamePart(decodeSessionID(sessionID))))
	if err != nil {
		return false
	}
	for _, entry := range entries {
		name := entry.Name()
		if strings.HasPrefix(name, turnCompletionPrefix) && strings.HasSuffix(name, turnCompletionSuffix) {
			return true
		}
	}
	return false
}
