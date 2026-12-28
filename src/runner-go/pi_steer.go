package main

import (
	"context"
	"errors"
	"strings"
	"sync"
	"time"
)

// Mid-turn messages on PI (SESSION_PI_STEER_V1, docs/pi-runtime-contract.md §6.3). PI's `steer` command queues a
// message, which PI reads into the conversation after the running tool batch and before the next model call. The
// runner sends one only into the turn it was meant for (TargetTurnID), and reports it in two stages: written when
// PI queued it, acknowledged when orbit-gate.ts reports a user message with its text entering the conversation (the
// claim receipt). A message still unclaimed when the turn settles was never read, and fails as retryable.

const piSteerTimeout = 10 * time.Second

var (
	errPiSteerTargetExpired   = errors.New("steer target turn is no longer active")
	errPiSteerWaitingApproval = errors.New("turn is waiting on a pending approval")
	errPiSteerDuplicate       = errors.New("steer already delivered for this turn")
	errPiSteerDropped         = errors.New("the turn ended before Pi read this message into the conversation; it was not delivered")
)

type piSteerState struct {
	activeID        string
	stopped         bool
	waitingApproval bool
}

type piPendingSteer struct {
	turnID string
	text   string
	// written is closed once deliver has reported the steer; its acknowledgement waits for that.
	written chan struct{}
}

// piSteerCoordinator delivers steers to the active PI turn, one at a time, and settles each by its claim receipt.
type piSteerCoordinator struct {
	ctx          context.Context
	t            *Transport
	job          *ClaimedSession
	runtimeID    string
	send         func(ctx context.Context, text string) error
	emitFor      emitTurnFn
	completeTurn turnCompleter
	state        func() piSteerState

	mu      sync.Mutex
	seen    map[string]bool
	pending []piPendingSteer
	// acks are the acknowledgements on their way to the control plane, off the RPC reader.
	acks sync.WaitGroup
}

func newPiSteerCoordinator(ctx context.Context, t *Transport, job *ClaimedSession, runtimeID string,
	send func(context.Context, string) error, emitFor emitTurnFn, completeTurn turnCompleter, state func() piSteerState) *piSteerCoordinator {
	return &piSteerCoordinator{ctx: ctx, t: t, job: job, runtimeID: runtimeID, send: send, emitFor: emitFor,
		completeTurn: completeTurn, state: state, seen: map[string]bool{}}
}

func classifyPiSteerFailure(err error) dshSteerRefusal {
	switch {
	case errors.Is(err, errPiSteerDuplicate):
		return dshSteerRefusal{code: "E-DUPLICATE"}
	case errors.Is(err, errNoTurnToSteer):
		return dshSteerRefusal{code: "E-NO-ACTIVE-TURN", retryable: true, requeue: true}
	case errors.Is(err, errPiSteerTargetExpired):
		return dshSteerRefusal{code: "E-TARGET-MISMATCH", retryable: true, requeue: true}
	case errors.Is(err, errPiSteerWaitingApproval):
		return dshSteerRefusal{code: "E-WAITING-APPROVAL", retryable: true, requeue: true}
	case errors.Is(err, errPiSteerDropped):
		return dshSteerRefusal{code: "E-TURN-ENDED", retryable: true}
	}
	return dshSteerRefusal{code: "E-STEER-FAILED", retryable: true}
}

// deliver runs on the session loop: PI answers a steer at once, queued or refused.
func (c *piSteerCoordinator) deliver(resp *RunInboxResponse) {
	st := c.state()
	switch {
	case st.activeID == "" || st.stopped:
		c.refuse(resp, nil, errNoTurnToSteer)
		return
	case resp.TargetTurnID != "" && st.activeID != resp.TargetTurnID:
		c.refuse(resp, nil, errPiSteerTargetExpired)
		return
	case st.waitingApproval:
		c.refuse(resp, nil, errPiSteerWaitingApproval)
		return
	}
	c.mu.Lock()
	if c.seen[resp.TurnID] {
		c.mu.Unlock()
		c.refuse(resp, nil, errPiSteerDuplicate)
		return
	}
	c.seen[resp.TurnID] = true
	c.mu.Unlock()
	text, refs := prepareTextOnlyPrompt(c.ctx, c.t, c.job, resp, nil, nil)
	// Registered before it is sent: the receipt can come before the answer does.
	written := make(chan struct{})
	defer close(written)
	c.mu.Lock()
	c.pending = append(c.pending, piPendingSteer{turnID: resp.TurnID, text: strings.TrimSpace(text), written: written})
	c.mu.Unlock()
	ctx, cancel := context.WithTimeout(c.ctx, piSteerTimeout)
	err := c.send(ctx, text)
	cancel()
	// One already claimed was read by PI, whatever became of the answer: it is reported as delivered.
	if err != nil && c.drop(resp.TurnID) {
		var refused *piCommandError
		if errors.As(err, &refused) && strings.Contains(strings.ToLower(refused.Message), "not") {
			err = errNoTurnToSteer
		}
		c.refuse(resp, refs, err)
		return
	}
	user := map[string]interface{}{"text": resp.Content, "steer": true, "delivery": string(deliveryWritten),
		"runtimeSessionId": c.runtimeID, "localTurnId": resp.TurnID}
	if len(refs) > 0 {
		user["attachments"] = refs
	}
	c.emitFor(resp.TurnID, evUser, user)
	c.emitFor(resp.TurnID, evUserDelivery, map[string]interface{}{"turnId": resp.TurnID, "delivery": string(deliveryWritten)})
}

// drop forgets a steer that never reached PI, and reports whether it was still unclaimed.
func (c *piSteerCoordinator) drop(turnID string) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	for i, steer := range c.pending {
		if steer.turnID == turnID {
			c.pending = append(c.pending[:i:i], c.pending[i+1:]...)
			return true
		}
	}
	return false
}

// receipt is the gate's claim receipt for a user message PI read into the conversation: the oldest steer with its
// text is acknowledged. The prompt's own receipt matches none.
func (c *piSteerCoordinator) receipt(text string) {
	text = strings.TrimSpace(text)
	c.mu.Lock()
	var claimed *piPendingSteer
	for i, steer := range c.pending {
		if steer.text == text {
			claimed = &steer
			c.pending = append(c.pending[:i:i], c.pending[i+1:]...)
			break
		}
	}
	if claimed == nil {
		c.mu.Unlock()
		return
	}
	c.acks.Add(1)
	c.mu.Unlock()
	// It runs on the RPC reader, which must not wait on the control plane.
	go func() {
		defer c.acks.Done()
		<-claimed.written
		c.emitFor(claimed.turnID, evUserDelivery, map[string]interface{}{"turnId": claimed.turnID, "delivery": string(deliveryAcknowledged)})
		settleSteerTurn(claimed.turnID, nil, c.job, c.completeTurn)
	}()
}

// wait returns once every acknowledgement has been reported.
func (c *piSteerCoordinator) wait() { c.acks.Wait() }

// settleUnclaimed fails every steer PI had not read when its turn settled.
func (c *piSteerCoordinator) settleUnclaimed() {
	c.mu.Lock()
	unclaimed := c.pending
	c.pending = nil
	c.mu.Unlock()
	for _, steer := range unclaimed {
		c.emitFor(steer.turnID, evUserDelivery, map[string]interface{}{"turnId": steer.turnID, "delivery": string(deliveryFailed),
			"reason": errPiSteerDropped.Error(), "retryable": true})
		settleSteerTurn(steer.turnID, errPiSteerDropped, c.job, c.completeTurn)
	}
}

func (c *piSteerCoordinator) refuse(resp *RunInboxResponse, refs []map[string]interface{}, cause error) {
	refusal := classifyPiSteerFailure(cause)
	if refusal.code == "E-DUPLICATE" {
		logln("pi steer E-DUPLICATE for", c.job.SessionID+":", resp.TurnID)
		return
	}
	if refusal.requeue && resp.SteerRequeue {
		logln("pi steer", refusal.code, "for", c.job.SessionID+": provably not delivered, requeuing —", cause.Error())
		requeueSteerTurn(resp.TurnID, c.job, c.completeTurn)
		return
	}
	logln("pi steer", refusal.code, "for", c.job.SessionID+":", cause.Error())
	user := map[string]interface{}{"text": resp.Content, "steer": true, "delivery": string(deliveryFailed),
		"runtimeSessionId": c.runtimeID, "localTurnId": resp.TurnID}
	if len(refs) > 0 {
		user["attachments"] = refs
	}
	c.emitFor(resp.TurnID, evUser, user)
	c.emitFor(resp.TurnID, evUserDelivery, map[string]interface{}{"turnId": resp.TurnID, "delivery": string(deliveryFailed),
		"reason": cause.Error(), "retryable": refusal.retryable})
	settleSteerTurn(resp.TurnID, cause, c.job, c.completeTurn)
}
