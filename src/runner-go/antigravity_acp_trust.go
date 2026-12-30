package main

// A turn held while the owner answers a hooks trust card (antigravity_hook_trust.go).
//
// The guard refused to start agy on a hooks.json the owner can approve. Instead of failing the turn, the driver
// files the card and keeps the turn: its message has been shown but not sent to agy, and no agy is running. The
// session's loop goes on reading its inbox meanwhile, so the turn ends on an interrupt. What ends the hold:
//
//   - "Review and trust": the answer carries the record the server wrote. It joins the claim's records and the turn
//     is delivered, through the guard again: the file is read once more, so one changed while the card was open
//     is asked about again, once.
//   - "Use Bypass for this session": the card is declined and the server changes the session's mode. That change
//     travels as a reload, which the inbox hands over only between turns, so it cannot reach this one: the answer
//     itself moves the session to Bypass here, where the guard checks nothing, and the turn is delivered. The
//     reload follows the turn and says the same.
//   - a plain no, an interrupt, or a card that could not be filed: the turn fails in the guard's words.

import (
	"context"
	"path/filepath"
)

// agyHooksTrustedEvent is the system event a trusted hooks.json is reported with; it carries the notice the transcript shows.
const agyHooksTrustedEvent = "agy_hooks_trusted"

type agyHeldTurn struct {
	resp *RunInboxResponse
	text string
	// need is the refusal being asked about; asked are the file states already asked about in this turn.
	need    agyHooksTrustNeeded
	asked   map[string]bool
	cancel  context.CancelFunc
	answers chan agyHookTrustAnswer
}

type agyHookTrustAnswer struct {
	held     *agyHeldTurn
	key      string
	decision *ApprovalDecisionResponse
}

// holdForHookTrust files the trust card for need and keeps the turn until it is answered. False when the question
// cannot be put: there is no control plane to ask, or this exact file was already asked about in this turn and is
// still not trusted.
func (d *agyACPDriver) holdForHookTrust(resp *RunInboxResponse, text string, need agyHooksTrustNeeded) bool {
	held := d.held
	if held == nil {
		held = &agyHeldTurn{resp: resp, text: text, asked: map[string]bool{}, answers: make(chan agyHookTrustAnswer, 4)}
	}
	key := need.hooks.key()
	if d.t == nil || held.asked[key] {
		return false
	}
	held.asked[key] = true
	held.need = need
	if held.cancel != nil {
		held.cancel()
	}
	ctx, cancel := context.WithCancel(d.ctx)
	held.cancel = cancel
	d.held = held
	if d.turn == nil {
		d.turn = newAgyACPActiveTurn(d.ctx, resp.TurnID, "")
	}
	d.noteHookTrust("agy_hooks_trust_asked", need.hooks)
	go func() {
		var decision *ApprovalDecisionResponse
		id, err := d.t.createApproval(ctx, d.job.SessionID, need.hooks.card(resp.TurnID))
		if err == nil {
			decision, err = awaitApprovalDecision(ctx, d.t, d.job.SessionID, id)
		}
		if err != nil {
			logln("antigravity acp:", d.job.SessionID+":", "hooks trust card:", err)
		}
		select {
		case held.answers <- agyHookTrustAnswer{held: held, key: key, decision: decision}:
		case <-ctx.Done():
		}
	}()
	return true
}

// endHold stops waiting for a card; the turn it held goes on or ends with its caller.
func (d *agyACPDriver) endHold() {
	held := d.held
	if held == nil {
		return
	}
	d.held = nil
	if held.cancel != nil {
		held.cancel()
	}
}

func (d *agyACPDriver) heldAnswerCh() <-chan agyHookTrustAnswer {
	if d.held == nil {
		return nil
	}
	return d.held.answers
}

// handleHookTrustAnswer acts on the owner's answer to the card the held turn is waiting on.
func (d *agyACPDriver) handleHookTrustAnswer(answer agyHookTrustAnswer) {
	held := d.held
	if held == nil || answer.held != held || answer.key != held.need.hooks.key() {
		return // an earlier card's answer
	}
	decision := answer.decision
	switch {
	case decision != nil && decision.Status == "ALLOWED" && decision.AgyHookTrust != nil:
		// The server's record, not the yes: the guard reads the file again and matches it against this.
		d.job.AgyHookTrust = withAgyHookTrust(d.job.AgyHookTrust, *decision.AgyHookTrust)
		d.noteHookTrust(agyHooksTrustedEvent, held.need.hooks)
		d.deliverTurn(held.resp, held.text)
	case decision != nil && decision.UseBypass:
		// The server changed the session's mode before it recorded this answer (SessionsService.decideApproval).
		d.job.Agent.PermissionMode = "bypassPermissions"
		d.job.notePermissionMode("bypassPermissions")
		d.deliverTurn(held.resp, held.text)
	default:
		if decision == nil {
			// Nobody answered, so the session that created this one is told (antigravity_refusal_notice.go).
			d.refusedConfig = agyRefusalFields(held.need)
		}
		d.failHeldTurn()
	}
}

// failHeldTurn ends the held turn on the guard's refusal.
func (d *agyACPDriver) failHeldTurn() {
	if held := d.held; held != nil {
		d.failureCode = agyRefusalCode(held.need)
		d.finishTurn(nil, held.need.Error())
	}
}

func (d *agyACPDriver) noteHookTrust(subtype string, hooks agyHooksInspection) {
	if d.emit == nil {
		return
	}
	payload := map[string]interface{}{
		"subtype":  subtype,
		"provider": providerAntigravity,
		"path":     hooks.Path,
		"sha256":   hooks.SHA256,
	}
	if subtype == agyHooksTrustedEvent {
		// The line every client draws under the answered card, before the held message is delivered.
		payload["notice"] = "Trusted " + filepath.Join(filepath.Base(filepath.Dir(hooks.Path)), filepath.Base(hooks.Path)) +
			" (sha256 " + hooks.SHA256[:4] + "…" + hooks.SHA256[len(hooks.SHA256)-4:] + ")"
	}
	d.emit(evSystem, payload)
}
