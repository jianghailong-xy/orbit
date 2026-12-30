package main

import (
	"fmt"
	"sync"
	"time"
)

// What keeps the worktree sweep and a starting session out of each other's checkout.
//
// The sweep used to run on the claim loop, so no session could start while it removed anything, and none of any other
// session either: on 2026-12-15 three queued sessions waited up to four and a half minutes on an idle runner whose
// slow volume took that long to give up five old checkouts. It now runs beside the loop (worktreeSweeper.start), and
// what the loop gave for free is a hold on one checkout at a time: the sweep's from before it judges a checkout until
// that one is gone or kept, a start's from before it looks at the checkout until its supervisor is registered or
// active. So a start waits for the sweep only over its own session's checkout, and the sweep never waits: it passes
// over a checkout that is held, and the next sweep judges it.

// holdCheckout takes the hold on session id's checkout for its start, waiting while the sweep has it. The returned
// func ends it.
func (p *sessionPool) holdCheckout(id string) func() {
	var began time.Time
	for {
		p.mu.Lock()
		held := p.checkoutHolds[id]
		if held == nil {
			release := p.holdCheckoutLocked(id)
			p.mu.Unlock()
			if !began.IsZero() {
				logln(fmt.Sprintf("session %s — waited %s for the sweep to be done with its checkout",
					id, time.Since(began).Round(time.Millisecond)))
			}
			return release
		}
		p.mu.Unlock()
		if began.IsZero() {
			began = time.Now()
		}
		<-held
	}
}

// holdCheckoutForSweep takes the hold for the sweep, or answers false when somebody has it or the run loop is
// stopping (stopSweeping). What the sweep knew about the session from before is stale: it asks the pool again.
func (p *sessionPool) holdCheckoutForSweep(id string) (func(), bool) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.sweepStopped || p.checkoutHolds[id] != nil {
		return nil, false
	}
	return p.holdCheckoutLocked(id), true
}

func (p *sessionPool) holdCheckoutLocked(id string) func() {
	if p.checkoutHolds == nil {
		p.checkoutHolds = map[string]chan struct{}{}
	}
	held := make(chan struct{})
	p.checkoutHolds[id] = held
	var once sync.Once
	return func() {
		once.Do(func() {
			p.mu.Lock()
			delete(p.checkoutHolds, id)
			p.mu.Unlock()
			close(held)
		})
	}
}

// stopSweeping makes the sweep under way stop after the checkout it is on: it is handed no other.
func (p *sessionPool) stopSweeping() {
	p.mu.Lock()
	p.sweepStopped = true
	p.mu.Unlock()
}

func (p *sessionPool) sweepingStopped() bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.sweepStopped
}
