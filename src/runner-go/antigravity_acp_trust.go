package main

// A turn held while the owner answers a hooks trust card (antigravity_hook_trust.go).
//
// The guard refused to start agy on a hooks.json the owner can approve. Instead of failing the turn, the driver
// files the card and keeps the turn: its message has been shown but not sent to agy, and no agy is running. The
// session's loop goes on reading its inbox meanwhile, so the turn ends on an interrupt, and a mode change applies
// to it. What ends the hold:
//
//   - "Review and trust": the answer carries the record the server wrote. It joins the claim's records and the turn
//     is delivered, through the guard again: the file is read once more, so one changed while the card was open
//     is asked about again, once.
//   - "Use Bypass for this session": the card is declined and the server changes the session's mode, which arrives
//     as a reload. In Bypass the guard checks nothing, and the turn is delivered.
//   - a plain no, an interrupt, or a card that could not be filed: the turn fails in the guard's words.

import (
	"context"
	"errors"
	"path/filepath"
	"time"
)

// agyHooksTrustedEvent is the system event a trusted hooks.json is reported with; it carries the notice the transcript shows.
const agyHooksTrustedEvent = "agy_hooks_trusted"

// agyHeldBypassWait is how long a turn whose owner chose Bypass waits for the mode change to arrive.
var agyHeldBypassWait = 60 * time.Second

type agyHeldTurn struct {
	resp *RunInboxResponse
	text string
	// need is the refusal being asked about; asked are the file states already asked about in this turn.
	need    agyHooksTrustNeeded
	asked   map[string]bool
	cancel  context.CancelFunc
	answers chan agyHookTrustAnswer
	// bypass runs once the owner chose Bypass, until the reload that carries it.
	bypass *time.Timer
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
	if held.bypass != nil {
		held.bypass.Stop()
	}
}

func (d *agyACPDriver) heldAnswerCh() <-chan agyHookTrustAnswer {
	if d.held == nil {
		return nil
	}
	return d.held.answers
}

func (d *agyACPDriver) heldBypassTimeoutC() <-chan time.Time {
	if d.held == nil || d.held.bypass == nil {
		return nil
	}
	return d.held.bypass.C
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
		if held.bypass == nil {
			held.bypass = time.NewTimer(agyHeldBypassWait)
		}
	default:
		d.failHeldTurn()
	}
}

// heldTurnReloaded runs after a reload reached a session whose turn is held: the mode may have changed.
func (d *agyACPDriver) heldTurnReloaded() {
	held := d.held
	if held == nil {
		return
	}
	_, err := d.inspectProjectConfig()
	var need agyHooksTrustNeeded
	if errors.As(err, &need) && need.hooks.key() == held.need.hooks.key() {
		if held.bypass != nil {
			// They chose Bypass and the session was handed a mode that still checks: nothing more to wait for.
			d.failHeldTurn()
		}
		return // the same question is still open
	}
	d.deliverTurn(held.resp, held.text)
}

// failHeldTurn ends the held turn on the guard's refusal.
func (d *agyACPDriver) failHeldTurn() {
	if held := d.held; held != nil {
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
