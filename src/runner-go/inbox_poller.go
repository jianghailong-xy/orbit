package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"sync"
	"time"
)

// The inbox poller (docs/runner-link-design.md §5.5, §5.6, §7): how one engine generation of a session takes the turns
// the control plane hands it. Every session loop takes its turns through one: claude (session.go), codex
// (codex_appserver.go, and the exec loop in codex.go), kimi (kimi_acp.go), opencode (opencode.go), antigravity
// (antigravity.go), cursor (cursor_acp.go) and dsh (dsh_acp.go). It does for all of them what each did on its own: the
// loop that fetches, the wait after a fetch that failed, and the table of turns being processed that a turn handed
// over again is checked against.
//
// The inbox answers at once and never waits for a turn, so the poller fetches only when there is something to fetch,
// and never on a timer:
//
//   - its first fetch: nothing has been heard about the session yet;
//   - an InboxHint for the session, or the session named in the HintState of a HeartbeatAck (link_hints.go);
//   - after a fetch that handed it a turn: more may wait behind it, so it fetches until the inbox answers nothing;
//   - after a fetch that failed, once its backoff has passed: exponential with full jitter from inboxBackoffMin to
//     inboxBackoffMax, never sooner than the answer's retry_after. The question the fetch asked is still open, and
//     no hint need ever answer it: a turn handed out under this generation's lease whose answer was lost is IN_FLIGHT,
//     which no HintState names.
//
// A transport with no link has no hints to wait for: the daemon's always has the link, and only the session loops' unit
// tests run on one, fetching one after another from a control plane of their own.
//
// Every fetch says which message or shell turn this process is running in the session (runningTurnId,
// which linkMode.call adds from what the poller records): the control plane hands a turn of this generation's lease
// straight back when the fetch does not name it, which is a fetch whose answer was lost (§5.6), rather than when its
// lease runs out 300 s later. A turn counts as running from the answer that handed it over until the control plane
// takes its turn completion (linkMode.turnDone) or the generation ends (close). The table of turns being processed is
// what keeps a turn handed over again from running twice.
//
// A turn of any other kind — interrupt, end, diff, setconfig, reload, withdraw, a steer — is handed to the session loop
// once. The control plane answers a control turn as it hands it out and never leases a steer again, and over the link
// hands either out again only to a fetch sent again under the request id that handed it out, whose answer never
// arrived (§5.6, task B2b); a second copy that arrives all the same is dropped here, so that it cannot interrupt,
// reconfigure or steer the engine a second time. A fetch over the link that got no answer at all is therefore
// followed by one under its request id, however long the link stays down, until one is answered (linkRequestIDs).
//
// A message or shell turn waits for the session's turn permit before it is handed to the session loop (holdTurns,
// docs/runner-update-drain-design.md §7.2). While the permit does not come — the pool drains for an update
// (heldForUpdate), a Claude login swap holds the folder, the runner has no capacity yet — the poller holds the turn and
// goes on fetching, so a control turn filed behind it (interrupt, end, steer, withdraw, setconfig, diff) is handed to
// the session loop all the same. An interrupt hands the held turn back unrun, as INTERRUPTED (handBackHeldTurn), before
// the loop acts on it as it acts on any interrupt. A turn whose permit is there at once is handed on at once, as before.
//
// An interrupt also stops the `!` shell command the session loop is running, when it is running one
// (shell_turn_stop.go): the poller is what reads the interrupt, so the poller ends the command, and the loop that ran it
// settles the turn. A loop that reads its inbox on the goroutine it runs the command on reads it through readWhile
// meanwhile.
//
// A fetch refused for the lease (isLeaseOwnershipError: 409, 403, 404) ends the poller: the generation never owns the
// inbox again. Nor does a poller whose context has ended, or that has been closed, ever fetch again: the engine it
// fetched for is gone, and a control turn handed to it would have no receiver (retirePendingGeneration in
// session.go releases the generation's lease for the same reason).

const (
	// The backoff after a failed fetch (§7): exponential, with full jitter.
	inboxBackoffMin = time.Second
	inboxBackoffMax = 30 * time.Second
)

// errInboxPollerClosed is a poller asked for a turn once its generation has ended.
var errInboxPollerClosed = errors.New("the engine generation's inbox poller is closed")

// inboxPoller is the inbox of one engine generation of a session. next is called from one goroutine at a time; the
// table and close from any.
type inboxPoller struct {
	t               *Transport
	sessionID       string
	leaseGeneration string
	// gate says that there is something to fetch: link_hints.go marks it from the time the poller is made until it is
	// closed. Nil on a transport with no link.
	gate *linkGate
	// failures counts the fetches in a row that failed, for the backoff.
	failures int
	// ids is the request id its fetches go under over the link, kept while one gets no answer.
	ids linkRequestIDs

	mu     sync.Mutex
	closed bool
	// turns are the turns being processed, by id. A loop that never hands back a turn once it has settled it keeps it
	// marked for the generation's life.
	turns map[string]bool
	// handed is the message or shell turn the control plane handed this generation last: what close stops counting as
	// the turn this process runs in the session.
	handed string
	// fetches counts the fetches begun, and settled is, by turn id, how many had been when clearInflight last ended the
	// turn's processing (stale).
	fetches int
	settled map[string]int
	// once are the turns of every other kind handed to this generation, by id: each is handed to the session loop once.
	once map[string]bool

	// permit and handBack are what holdTurns set: the session loop's wait for its turn permit, and what hands a held
	// turn back unrun. Nil on a poller the loop waits for its permits behind itself.
	permit   turnPermitWaiter
	handBack func(*RunInboxResponse)
	// held is the message or shell turn fetched whose permit has not come yet. Under mu, so that close can end its wait.
	held *heldTurn

	// stopShell ends the `!` shell command the session loop is running, nil while it runs none, and shellStops are the
	// interrupt turns that ended one, by id (shell_turn_stop.go). Under mu.
	stopShell  context.CancelCauseFunc
	shellStops map[string]bool
	// ahead is a fetch readWhile left out, and aside what it read while its command ran: next hands those on first, in
	// order. Touched only by the goroutine that calls next.
	ahead chan inboxAnswer
	aside []inboxAnswer
}

// heldTurn is a message or shell turn waiting for its permit (holdTurns).
type heldTurn struct {
	resp   *RunInboxResponse
	cancel context.CancelFunc
	done   chan struct{} // closed when the wait has returned
	// What the wait came to, read once done is closed: whether the permit came, and whether the wait ended only
	// because the context of the fetch that started it did.
	ok, ctxEnded bool
}

// newInboxPoller is the inbox of the engine generation leaseGeneration of a session. close ends it with the generation.
func newInboxPoller(t *Transport, sessionID, leaseGeneration string) *inboxPoller {
	p := &inboxPoller{t: t, sessionID: sessionID, leaseGeneration: leaseGeneration, turns: map[string]bool{}, settled: map[string]int{}, once: map[string]bool{}}
	if t.link != nil {
		p.gate = t.link.gates.openInbox(sessionID)
	}
	return p
}

// next is the next turn the control plane hands this generation. It waits for one for as long as ctx lasts, and fails
// only when ctx ends (ctx's error), when the poller is closed (errInboxPollerClosed), or when a fetch is refused for the
// lease (isLeaseOwnershipError), which ends the generation's hold on the inbox.
func (p *inboxPoller) next(ctx context.Context) (*RunInboxResponse, error) {
	// What readWhile read while a shell command ran, and the fetch it left out, come first (shell_turn_stop.go).
	if len(p.aside) > 0 {
		a := p.aside[0]
		p.aside = p.aside[1:]
		return a.resp, a.err
	}
	if p.ahead != nil {
		select {
		case a := <-p.ahead:
			p.ahead = nil
			return a.resp, a.err
		case <-ctx.Done():
			return nil, ctx.Err()
		}
	}
	return p.fetch(ctx)
}

// fetch is next's own wait for a turn from the control plane.
func (p *inboxPoller) fetch(ctx context.Context) (*RunInboxResponse, error) {
	for {
		if err := p.stopped(ctx); err != nil {
			return nil, err
		}
		if resp := p.permitted(ctx); resp != nil {
			return resp, nil
		}
		if p.gate != nil {
			// A held turn whose permit comes ends the wait for a hint: it is handed on at once.
			takeCtx, stopTake := ctx, func() {}
			if h := p.heldTurn(); h != nil {
				takeCtx, stopTake = contextUntilClosed(ctx, h.done)
			}
			due, err := p.t.link.gates.take(takeCtx, func() *linkGate { return p.gate }, linkHintWait)
			stopTake()
			if err != nil {
				if ctx.Err() == nil && takeCtx.Err() != nil {
					continue // the held turn's wait ended
				}
				return nil, err
			}
			if !due {
				continue // nothing said there is anything to fetch
			}
			if err := p.stopped(ctx); err != nil {
				return nil, err
			}
		}
		p.mu.Lock()
		p.fetches++
		fetch := p.fetches
		p.mu.Unlock()
		resp, err := p.t.inbox(p.ids.with(ctx), p.sessionID, p.leaseGeneration)
		p.ids.settle(err)
		if err != nil {
			if err := p.stopped(ctx); err != nil {
				return nil, err
			}
			if isLeaseOwnershipError(err) {
				return nil, err
			}
			p.failures++
			wait := inboxBackoff(p.failures, err)
			p.markDue() // the question the fetch asked is still open
			logln(fmt.Sprintf("inbox poll failed for %s: %v; fetching again in %s", p.sessionID, err, wait.Round(time.Millisecond)))
			timer := time.NewTimer(wait)
			select {
			case <-ctx.Done():
				timer.Stop()
				return nil, ctx.Err()
			case <-timer.C:
			}
			continue
		}
		p.failures = 0
		if resp == nil {
			continue // nothing to hand out
		}
		resp.fetch = fetch
		handed := p.handedOver(resp)
		if handed == handedClosed {
			return nil, errInboxPollerClosed
		}
		p.markDue() // more may wait behind it
		if handed == handedAgain {
			logln(fmt.Sprintf("inbox of %s handed over %s turn %s again; it was handed over once and takes effect once",
				p.sessionID, resp.Kind, resp.TurnID))
			continue
		}
		// A main checkout result line: written here, once, and never a turn for the session loop
		// (main_checkout_notice.go). After the check above, so a copy handed over again is not written twice.
		if takeMainCheckoutNotice(p.sessionID, resp) {
			continue
		}
		if p.waitsForPermit(resp) {
			if h := p.heldTurn(); h != nil {
				if h.resp.TurnID == resp.TurnID {
					continue // the held turn, handed over again while it waits
				}
				// The control plane hands out one executable turn at a time, so this is not expected: the session
				// loop waits for this one's permit itself, as it always did.
				return resp, nil
			}
			if p.permit(permitProbe) {
				return resp, nil // its permit is here: nothing waits
			}
			p.hold(ctx, resp)
			continue
		}
		if resp.Kind == "interrupt" {
			p.stopShellTurn(resp)
			p.handBackHeld()
			// Stopped while its queued message waits for the update, the session holds a slot nothing runs under:
			// it is given back, and the control plane, which the Stop left idle, says so (§7.4).
			if p.t.draining != nil && p.t.draining() && p.t.returnHeldSlot != nil {
				go p.t.returnHeldSlot(p.sessionID)
			}
		}
		return resp, nil
	}
}

// permitProbe is a context that has ended: a permit wait asked under it answers whether the permit is there now,
// without waiting for it (waitActive checks before it waits). It is the same check the loop's own wait makes.
var permitProbe = func() context.Context {
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	return ctx
}()

// isPermitProbe is whether a permit wait is the poller asking whether the permit is there now (permitProbe), rather
// than a wait for it.
func isPermitProbe(ctx context.Context) bool { return ctx == permitProbe }

// holdTurns makes the poller wait for the turn permit of every message or shell turn it fetches before it hands the
// turn to the session loop, and go on fetching meanwhile, so that a control turn filed behind a held turn is handed on
// (docs/runner-update-drain-design.md §7.2). wait is the loop's waitTurnPermit; an interrupt that arrives while a turn
// is held hands that turn back unrun through completeTurn (handBackHeldTurn). Called once, before the first next.
//
// The loop still asks waitTurnPermit for each message or shell turn it is handed: the poller hands on a held turn
// once its wait has returned, and the loop's own wait then decides, at once, whether it runs.
func (p *inboxPoller) holdTurns(wait turnPermitWaiter, job *ClaimedSession, completeTurn turnCompleter) {
	p.permit = wait
	p.handBack = func(resp *RunInboxResponse) { handBackHeldTurn(resp, job, completeTurn) }
}

// heldTurnStoppedResult is the result of a turn an interrupt handed back while it waited for its permit.
const heldTurnStoppedResult = "Stopped before it started: nothing ran."

// handBackHeldTurn answers a message or shell turn that never started because an interrupt arrived while it waited for
// its permit: INTERRUPTED, under the subtype an interrupted turn is reported with, and with nothing run. The control
// plane settles it as it settles a stopped turn, which is not a turn lost without a word.
func handBackHeldTurn(resp *RunInboxResponse, job *ClaimedSession, completeTurn turnCompleter) {
	logln(fmt.Sprintf("an interrupt arrived while %s turn %s of %s waited for its permit; handing it back unrun", resp.Kind, resp.TurnID, job.SessionID))
	if err := completeTurn(TurnCompleteRequest{
		TurnID:           resp.TurnID,
		Status:           stInterrupted,
		Result:           heldTurnStoppedResult,
		Subtype:          "interrupted",
		RuntimeSessionID: currentRuntimeSessionID(job),
		BranchSha:        effectiveBranchSha(job.WT), BranchCommits: branchCommits(job.WT),
	}); err != nil {
		logln("held turn turn-complete failed for", job.SessionID+":", err)
	}
}

// waitsForPermit is whether resp is a turn the poller holds until its permit comes: a message or shell turn, once
// holdTurns has been called, and not one being processed already (a redelivery of a running turn goes straight on).
func (p *inboxPoller) waitsForPermit(resp *RunInboxResponse) bool {
	return p.permit != nil && (resp.Kind == "message" || resp.Kind == "shell") && !p.isInflight(resp.TurnID)
}

// heldTurn is the turn held for its permit, nil when none is.
func (p *inboxPoller) heldTurn() *heldTurn {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.held
}

// hold starts the wait for resp's permit, under ctx.
func (p *inboxPoller) hold(ctx context.Context, resp *RunInboxResponse) {
	waitCtx, cancel := context.WithCancel(ctx)
	h := &heldTurn{resp: resp, cancel: cancel, done: make(chan struct{})}
	p.mu.Lock()
	if p.closed {
		p.mu.Unlock()
		cancel()
		return
	}
	p.held = h
	p.mu.Unlock()
	logln(fmt.Sprintf("%s turn %s of %s waits for its permit; its inbox is read meanwhile", resp.Kind, resp.TurnID, p.sessionID))
	go func() {
		h.ok = p.permit(waitCtx)
		h.ctxEnded = !h.ok && ctx.Err() != nil
		close(h.done)
	}()
}

// permitted is the held turn once its wait has returned, for the session loop, and nil while it still waits. A wait
// that ended only with the context of an earlier call starts again under ctx.
func (p *inboxPoller) permitted(ctx context.Context) *RunInboxResponse {
	h := p.heldTurn()
	if h == nil {
		return nil
	}
	select {
	case <-h.done:
	default:
		return nil
	}
	p.mu.Lock()
	p.held = nil
	p.mu.Unlock()
	h.cancel()
	if h.ctxEnded {
		p.hold(ctx, h.resp)
		return nil
	}
	// The permit came, or the wait said no (the session left the pool): the loop's own wait decides which.
	return h.resp
}

// handBackHeld hands back unrun the turn held for its permit, if one is: an interrupt arrived behind it. Its wait ends
// first, so it cannot be handed on as well.
func (p *inboxPoller) handBackHeld() {
	p.mu.Lock()
	h := p.held
	p.held = nil
	p.mu.Unlock()
	if h == nil {
		return
	}
	h.cancel()
	<-h.done
	p.handBack(h.resp)
}

// contextUntilClosed is ctx, ended early when done is closed. stop releases it.
func contextUntilClosed(ctx context.Context, done <-chan struct{}) (context.Context, func()) {
	c, cancel := context.WithCancel(ctx)
	go func() {
		select {
		case <-done:
			cancel()
		case <-c.Done():
		}
	}()
	return c, cancel
}

// handover is what handedOver made of a turn a fetch brought back.
type handover int

const (
	handedOn     handover = iota // a turn for the session loop
	handedAgain                  // a turn other than a message or shell turn, handed to this generation already
	handedClosed                 // the poller was closed while the fetch was out
)

// stopped is why the poller fetches nothing more, nil while it may.
func (p *inboxPoller) stopped(ctx context.Context) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.closed {
		return errInboxPollerClosed
	}
	return nil
}

// markDue makes the next fetch go at once.
func (p *inboxPoller) markDue() {
	if p.gate != nil {
		p.t.link.gates.mark(p.gate)
	}
}

// handedOver records a turn the control plane handed this generation, unless the poller was closed while the fetch was
// out: a message or shell turn is the one this process runs in the session from now on, and a turn of any other kind
// is handed on the first time only. Under p.mu, so that close cannot come between the check and the record.
func (p *inboxPoller) handedOver(resp *RunInboxResponse) handover {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.closed {
		return handedClosed
	}
	if resp.Kind == "message" || resp.Kind == "shell" {
		p.handed = resp.TurnID
		if p.t.link != nil {
			p.t.link.handedTurn(p.sessionID, resp)
		}
		return handedOn
	}
	// A steer the engine could not take is put back in the queue as a message under its own id, and that comes
	// through above.
	if p.once[resp.TurnID] {
		return handedAgain
	}
	p.once[resp.TurnID] = true
	return handedOn
}

// close ends the poller with its engine generation: it fetches nothing more, no hint marks it, and the turn it was handed
// last is no longer one this process runs in the session.
func (p *inboxPoller) close() {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.closed {
		return
	}
	p.closed = true
	if p.held != nil {
		p.held.cancel() // the generation ends: nothing will run the held turn here
	}
	if p.t.link != nil {
		p.t.link.gates.closeInbox(p.sessionID, p.gate)
		if p.handed != "" {
			p.t.link.turnDone(p.sessionID, p.handed)
		}
	}
}

// markInflight takes turnID for processing, and reports false when it is being processed already: the control plane
// hands a turn out again when its lease runs out while it still runs, and over the link when a fetch does not name it.
func (p *inboxPoller) markInflight(turnID string) bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.turns[turnID] {
		return false
	}
	p.turns[turnID] = true
	return true
}

// isInflight reports whether turnID is being processed.
func (p *inboxPoller) isInflight(turnID string) bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.turns[turnID]
}

// clearInflight ends turnID's processing: handed over again, it is processed again.
func (p *inboxPoller) clearInflight(turnID string) {
	if turnID == "" {
		return
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	delete(p.turns, turnID)
	p.settled[turnID] = p.fetches
}

// stale reports a copy of a message or shell turn that was fetched before this process settled the turn: the control
// plane handed the turn out again when its lease ran out, and the copy waited behind the turn's own completion. It is
// not run. A turn the control plane still owes, one it put back in its queue as unanswered, is handed over again by a
// fetch begun after the completion, which is asked for here, and that one runs.
func (p *inboxPoller) stale(resp *RunInboxResponse) bool {
	if resp.Kind != "message" && resp.Kind != "shell" {
		return false
	}
	p.mu.Lock()
	settled, ok := p.settled[resp.TurnID]
	p.mu.Unlock()
	if !ok || resp.fetch > settled {
		return false
	}
	logln(fmt.Sprintf("inbox of %s: %s turn %s was handed over again before its completion was answered; dropping the copy",
		p.sessionID, resp.Kind, resp.TurnID))
	if p.t.link != nil {
		p.t.link.turnDone(p.sessionID, resp.TurnID)
	}
	p.markDue()
	return true
}

// inboxBackoff is the wait before a fetch goes again after its failures-th failure in a row: exponential with full
// jitter, its ceiling from inboxBackoffMin doubling up to inboxBackoffMax, and never sooner than the failed answer asked
// (inboxRetryAfter).
func inboxBackoff(failures int, err error) time.Duration {
	ceiling := min(inboxBackoffMin<<min(max(failures-1, 0), 5), inboxBackoffMax)
	wait := time.Duration(linkJitter(int64(ceiling))) + time.Millisecond
	return max(wait, inboxRetryAfter(err))
}

// inboxRetryAfter is how long a failed fetch's answer asked to be waited before it is sent again: the retryAfterMs of a
// link call's refusal (runner-link-error.filter.ts), or else its Retry-After; 0 when it asked nothing.
func inboxRetryAfter(err error) time.Duration {
	var httpErr *transportHTTPError
	if !errors.As(err, &httpErr) {
		return 0
	}
	var body struct {
		RetryAfterMs int64 `json:"retryAfterMs"`
	}
	if json.Unmarshal([]byte(httpErr.body), &body) == nil && body.RetryAfterMs > 0 {
		return time.Duration(body.RetryAfterMs) * time.Millisecond
	}
	if wait, ok := wikiRetryAfter(httpErr.retryAfter, time.Now()); ok {
		return wait
	}
	return 0
}
