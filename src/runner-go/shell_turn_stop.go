package main

import (
	"context"
	"errors"
)

// A Stop while a `!` shell command runs.
//
// A person's `!` command is a turn the runner runs itself, with no engine in it, so nothing an engine does about an
// interrupt reaches it: the command has to be ended here. The inbox poller is what reads the interrupt, so the poller
// ends it (stopShellTurn, called from fetch): the command's process tree is killed, and the loop that ran it settles
// the turn INTERRUPTED with what the command had printed, under the one interrupt marker that Stop gets
// (runSynchronousShellTurn).
//
// The interrupt is still handed to the session loop afterwards, in its place, and the loop asks stoppedShellTurn before
// it acts on it: the marker is written, so the loop writes no second one, and it goes on to the engine only when the
// engine is in a turn of its own.
//
// For that the inbox has to be read while the command runs. The loops that take their turns from a goroutine of the
// poller's own (kimi, opencode, antigravity, cursor, dsh) read it anyway. The two that call next on the goroutine that
// runs the command (claude in session.go, codex in codex_appserver.go) run the command through readWhile, which reads
// the inbox meanwhile and keeps what it read for next to hand on, in the order it came, once the turn has settled: the
// loop still acts on one turn at a time.
//
// A task's EXECUTABLE acceptance command is not stopped this way. It is the server's own command, its turn is compared
// by exit code, and the control plane has no account of one that ended INTERRUPTED: an interrupt waits for it, as
// before.

// errShellTurnStopped is the cause a `!` shell command's context ends with when an interrupt stops it.
var errShellTurnStopped = errors.New("stopped by an interrupt")

// shellTurnStoppedResult is the result of a `!` shell turn an interrupt stopped.
const shellTurnStoppedResult = "Stopped: the command was killed before it finished."

// shellTurnStoppedNote is what a stopped command's output ends with, for the transcript and for the engine that is
// handed the output with the next message.
const shellTurnStoppedNote = "\n[orbit: stopped — the command was killed before it finished.]"

// inboxAnswer is what one next gave.
type inboxAnswer struct {
	resp *RunInboxResponse
	err  error
}

// beginShellTurn is the context a foreground shell turn runs under: ctx, ended early by an interrupt the poller reads
// while the command runs. end is called once the command has returned, and reports whether an interrupt stopped it.
// An acceptance command runs under ctx itself, which no interrupt ends.
func (p *inboxPoller) beginShellTurn(ctx context.Context, resp *RunInboxResponse) (context.Context, func() bool) {
	if resp.TaskAcceptance {
		return ctx, func() bool { return false }
	}
	shellCtx, cancel := context.WithCancelCause(ctx)
	p.mu.Lock()
	p.stopShell = cancel
	p.mu.Unlock()
	return shellCtx, func() bool {
		p.mu.Lock()
		p.stopShell = nil
		p.mu.Unlock()
		stopped := errors.Is(context.Cause(shellCtx), errShellTurnStopped)
		cancel(nil)
		return stopped
	}
}

// stopShellTurn ends the `!` shell command the session loop is running, if it is running one: interrupt arrived behind
// it. Every interrupt read before the command has returned counts as having stopped it, so a second press of Stop
// writes no second marker.
func (p *inboxPoller) stopShellTurn(interrupt *RunInboxResponse) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.stopShell == nil {
		return
	}
	if p.shellStops == nil {
		p.shellStops = map[string]bool{}
	}
	p.shellStops[interrupt.TurnID] = true
	p.stopShell(errShellTurnStopped)
}

// stoppedShellTurn reports whether interrupt stopped a `!` shell command: its marker is written with that turn, and
// the session loop has nothing left to stop for it unless its engine is in a turn of its own.
func (p *inboxPoller) stoppedShellTurn(interrupt *RunInboxResponse) bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.shellStops[interrupt.TurnID]
}

// readWhile runs a foreground shell turn off the goroutine that calls next, and reads the inbox under ctx until run
// returns, so that an interrupt reaches the command (stopShellTurn). Every turn read meanwhile is kept, and next hands
// them on in order before it fetches again. The fetch that is out when run returns is not given up: its answer is the
// next one next gives, as if next had made it. Called from the goroutine that calls next, with the context it calls
// next with.
func (p *inboxPoller) readWhile(ctx context.Context, run func()) {
	done := make(chan struct{})
	go func() {
		defer close(done)
		run()
	}()
	for {
		if p.ahead == nil {
			ahead := make(chan inboxAnswer, 1)
			p.ahead = ahead
			go func() {
				resp, err := p.fetch(ctx)
				ahead <- inboxAnswer{resp, err}
			}()
		}
		select {
		case <-done:
			return
		case a := <-p.ahead:
			p.ahead = nil
			p.aside = append(p.aside, a)
			if a.err != nil {
				// The poller hands this generation nothing more: next gives the loop this once the turn has settled.
				<-done
				return
			}
		}
	}
}
