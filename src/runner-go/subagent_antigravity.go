package main

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
)

func init() {
	subagentChildRunners[providerAntigravity] = runAntigravityChild
}

// antigravityConversationLostNote is what a resumed SubAgent's result starts with when agy could not find the
// conversation it was asked to continue and started a new one (handleInit's notice, contract §4.3).
const antigravityConversationLostNote = "Antigravity could not find this SubAgent's earlier conversation and started a new one, so it did not have what it was told before."

// runAntigravityChild runs agy as a SubAgent (subagentChildRunner): launched by the session's own spawn code
// (agyDriver.spawn — Gemini directory, Google sign-in or key, approval gate) in the parent's cwd, every step parsed
// by handleAgyStep, one message, and the turn settled by the session's own settleTurn. No inbox, no turn-complete,
// no diff and no session meta. The Gemini directory, which holds agy's conversations, is under the run's state
// dir: on a resume that is the opening run's, so --conversation finds what that run said.
func runAntigravityChild(ctx context.Context, c subagentChild) (ExecResult, string, error) {
	conversation := ""
	if c.resume {
		conversation = c.engineSession
	}
	child := subagentChildJob(c.parent, c.exec, c.def, c.runID, providerAntigravity, conversation)
	if c.def.Readonly {
		// agy's plan mode refuses every command itself, so a read-only SubAgent runs under Orbit's approval hook, as
		// Default does: its writes refused, and the rest answered by the parent's mode (decideAntigravityToolCall).
		child.Agent.PermissionMode = "default"
	}
	trust, err := antigravityChildGuard(ctx, c, child)
	if err != nil {
		return ExecResult{Status: stFailed}, conversation, err
	}
	d := &agyDriver{
		ctx: ctx, t: c.t, job: child, execDir: c.cwd, scratchDir: firstNonEmpty(c.stateDir, c.scratch),
		emit: c.emit, setTurn: func(string) {}, hookTrust: trust,
	}
	defer func() {
		if d.stopTimer != nil {
			d.stopTimer.Stop()
		}
		if d.proc != nil {
			d.proc.stop(agyStopGrace)
		}
		pruneAntigravityBrainScratch(d.scratchDir, nil)
	}()
	if err := d.spawn(); errors.Is(err, errAgySignInRefused) {
		noteEngineSignedOut()
		return ExecResult{Status: stFailed}, conversation, errors.New(antigravityGoogleSignedOutMessage)
	} else if errors.Is(err, errAgySignInUnchecked) {
		return ExecResult{Status: stFailed}, conversation, errors.New(antigravityGoogleUnreachableMessage)
	} else if err != nil {
		return ExecResult{Status: stFailed}, conversation, errors.New("failed to start Antigravity: " + err.Error())
	}
	if d.proc != nil {
		c.started(d.proc.cmd)
	}
	turn := newAgyTurn(c.runID)
	d.turn = turn
	frame, err := json.Marshal(map[string]interface{}{
		"event":   "user",
		"message": map[string]interface{}{"content": c.prompt},
	})
	if err != nil {
		return ExecResult{Status: stFailed}, conversation, err
	}
	d.proc.send(append(frame, '\n'))

	lost := false
	end := func(result map[string]interface{}, failure string) (ExecResult, string, error) {
		status, _, errText, text := d.settleTurn(turn, result, failure)
		if lost && text != "" {
			text = antigravityConversationLostNote + "\n\n" + text
		}
		usage := turn.usage
		// agy reports no cost.
		res := subagentChildResult(status, text, errText, 0, &usage)
		if status == stFailed {
			res.Failure, res.Admission = turn.failure.wire(), turn.admission()
		}
		return res, child.RuntimeSessionID, nil
	}
	for {
		select {
		case <-ctx.Done():
			return ExecResult{Status: stCancelled}, child.RuntimeSessionID, nil
		case <-d.stopTimerC():
			d.stopTimer = nil
			if d.proc != nil {
				d.proc.cancel()
			}
		case event, ok := <-d.events():
			if !ok {
				d.proc.eventsDone = true
				continue
			}
			p := d.proc
			switch firstString(event, "event") {
			case "init":
				p.initialized = true
				if id := firstString(event, "conversation_id"); id != "" {
					lost = conversation != "" && id != conversation
					child.RuntimeSessionID = id
				}
			case "step_update":
				step := mapValue(event["step_update"])
				if step == nil {
					continue
				}
				if p.gate != nil {
					if problem := p.gate.check(step); problem != "" {
						// As breakGate: nothing would ask before agy acts, so it stops now.
						p.retiring = true
						p.interrupt()
						return end(nil, "Orbit stopped Antigravity because its approval hook is no longer in force: "+problem+".")
					}
				}
				handleAgyStep(step, turn, c.emit)
				if trust != nil && firstString(step, "step_type") == "tool" && !strings.EqualFold(firstString(step, "state"), "ACTIVE") {
					// agy reads a hooks.json again as it goes, so one changed since the owner approved it stops the run.
					if _, err := inspectAntigravityProjectConfig(c.cwd, child.Agent.PermissionMode, trust); err != nil {
						p.retiring = true
						p.interrupt()
						if notice := agySubagentRefusedNotice(c, err); notice != nil {
							c.emit(evSystem, notice)
						}
						return end(nil, err.Error())
					}
				}
			case "result":
				result := mapValue(event["result"])
				// A Google sign-in agy could not use: whether it was refused is known once it has exited.
				if p.google && !p.initialized && firstString(result, "error") == "authentication failed or timed out" {
					d.retire(agySignInEndGrace)
					continue
				}
				return end(result, "")
			}
		case <-d.exited():
			p := d.proc
			switch p.authEnd() {
			case agyAuthEndRefused:
				noteEngineSignedOut()
				return end(nil, antigravityGoogleSignedOutMessage)
			case agyAuthEndNetwork:
				return end(nil, antigravityGoogleUnreachableMessage)
			}
			return end(nil, p.exitDetail())
		}
	}
}

// antigravityChildGuard is the .agents guard for a SubAgent, and what its agy may load: nil for no hooks at all.
//
// In Auto a hooks.json can be trusted from a card, as in a session (antigravity_acp_trust.go): the card is filed under
// the parent, whose owner answers it, and the child starts on the answer. Headless Auto runs agy with
// --dangerously-skip-permissions, so there is no question a hook's "allow" could answer for Orbit; its "deny" blocks.
// Every other guarded mode keeps the refusal, since there agy's own refusals or Orbit's hook decide and what a second
// hook does to them is not measured.
//
// A refusal nobody answered on a card is put to the parent's owner as a notice, beside the error its agent gets.
func antigravityChildGuard(ctx context.Context, c subagentChild, child *ClaimedSession) (*agyGuardTrust, error) {
	var trust *agyGuardTrust
	if strings.TrimSpace(child.Agent.PermissionMode) == "auto" {
		trust = &agyGuardTrust{records: child.AgyHookTrust, pathEnv: envValue(antigravityEnv(child, c.cwd), "PATH")}
	}
	asked := map[string]bool{}
	for {
		trusted, err := inspectAntigravityProjectConfig(c.cwd, child.Agent.PermissionMode, trust)
		if err == nil {
			if len(trusted) == 0 {
				trust = nil
			}
			return trust, nil
		}
		var need agyHooksTrustNeeded
		if c.t != nil && errors.As(err, &need) && !asked[need.hooks.key()] {
			asked[need.hooks.key()] = true
			var decision *ApprovalDecisionResponse
			id, askErr := c.t.createApproval(ctx, c.parent.SessionID, need.hooks.card(c.runID))
			if askErr == nil {
				decision, askErr = awaitApprovalDecision(ctx, c.t, c.parent.SessionID, id)
			}
			switch {
			case ctx.Err() != nil:
				return nil, err // stopped: nobody is asked anything more
			case askErr != nil:
				logln("SubAgent", c.runID+":", "hooks trust card:", askErr)
			case decision.Status == "ALLOWED" && decision.AgyHookTrust != nil:
				// The server's record, not the yes: the file is read again and matched against this.
				trust.records = withAgyHookTrust(trust.records, *decision.AgyHookTrust)
				continue
			case decision.UseBypass:
				// The server moved the parent to Bypass before it recorded this answer, and the child runs in its mode.
				child.Agent.PermissionMode = "bypassPermissions"
				return nil, nil
			case decision.Status == "DENIED":
				return nil, err // the owner has read it and said no
			}
		}
		if notice := agySubagentRefusedNotice(c, err); notice != nil {
			c.emit(evSystem, notice)
		}
		return nil, err
	}
}
