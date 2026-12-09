package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"strings"
	"sync"
	"time"
)

// Kimi runs turns of its own: a background task that completes, or one its previous process lost
// (a recycled engine takes its shells with it), is told to the model as a turn Kimi opens by itself
// — on `session/resume` already, for the lost ones. ACP says nothing of such a turn opening:
//   - On kimi 2.6.0 (measured 2026-11-13), a `session/prompt` sent meanwhile was queued behind it
//     and answered `end_turn` at once without running (session 34tldRMFzXMU1CBLQ1GFZ).
//   - On kimi 2.9.0 (measured 2026-12-06), a `session/prompt` sent meanwhile is rejected with
//     `Invalid request: another turn is already in progress` (`{"code":"turn.agent_busy"}`), and
//     Kimi streams `session/update` notifications for its own turn (session 7FA915ZP2HOvcf2lfJzHHQ).
//
// So a prompt waits until no turn is open on the main agent's wire (resetting its quiet timeout
// whenever Kimi keeps writing to the wire), suppresses notification attribution while waiting,
// retries on `turn.agent_busy`, and — for older Kimi versions that still queue and answer
// `end_turn` at once — follows the queued prompt on the wire to its own end (readKimiTurnOutcome).

// kimiForeignTurnWait bounds how long a prompt waits on a quiet wire with a turn still open before
// probing with session/prompt anyway: a turn left open on the wire by something this reading does
// not know must not hold the session's messages forever. While Kimi keeps writing to the wire
// (steps, tool calls, usage), the quiet timer resets so an active own turn is never cut short.
var kimiForeignTurnWait = 10 * time.Minute

// kimiQueuedTurnWait bounds how long a prompt Kimi answered while a turn was open is followed on
// the wire to its own end (readKimiTurnOutcome): past it, the prompt reads as one Kimi never ran.
const kimiQueuedTurnWait = 30 * time.Minute

// kimiForeignTurnPoll is how often the wire is read while a prompt waits.
const kimiForeignTurnPoll = 100 * time.Millisecond

// kimiAgentBusyPoll is how long a prompt Kimi rejected with turn.agent_busy waits before re-checking
// the wire and retrying (e.g. a race before Kimi flushes turn.prompt, or a quiet-timeout probe while
// a long silent command in Kimi's own turn is still running).
var kimiAgentBusyPoll = 500 * time.Millisecond

// isKimiAgentBusy reports whether a session/prompt RPC failure is Kimi rejecting the prompt because
// another turn (typically a background-task notification turn Kimi opened on its own) is already in
// progress.
func isKimiAgentBusy(err error) bool {
	failure, ok := err.(*kimiRPCFailure)
	if !ok || failure.method != "session/prompt" {
		return false
	}
	if strings.EqualFold(firstString(mapValue(failure.err.Data), "code"), "turn.agent_busy") {
		return true
	}
	return strings.Contains(strings.ToLower(failure.err.Message), "another turn is already in progress")
}

// kimiTurnLedger follows, on the main agent's wire, which turn is open: one turn.prompt without its
// turn.ended. It reads only what was written while this process runs — a turn a killed process left
// open never ends, and must not read as running.
type kimiTurnLedger struct {
	mu   sync.Mutex
	home string
	id   string
	wire string
	off  int64
	open json.RawMessage
}

// newKimiTurnLedger starts following session id's wire in home from where it ends now. Called
// before the session is resumed, so a turn Kimi opens while resuming is read.
func newKimiTurnLedger(home, id string) *kimiTurnLedger {
	l := &kimiTurnLedger{home: home, id: id}
	l.wire, l.off = kimiTurnWire(home, id)
	return l
}

// setSession names the session once it is known (a new one), keeping the reading of a wire
// already found.
func (l *kimiTurnLedger) setSession(id string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.wire == "" {
		l.id = id
	}
}

// poll reads newly written complete lines of the main agent's wire, reporting whether a main-agent
// turn is open now and whether the wire grew since the previous read.
func (l *kimiTurnLedger) poll() (open, advanced bool) {
	if l == nil {
		return false, false
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.wire == "" {
		// A wire that did not exist when this process started (a new session's appears with its
		// first turn) holds only what this process wrote: all of it is read.
		if l.wire, _ = kimiTurnWire(l.home, l.id); l.wire == "" {
			return false, false
		}
		l.off = 0
	}
	f, err := os.Open(l.wire)
	if err != nil {
		return l.open != nil, false
	}
	defer f.Close()
	data, err := io.ReadAll(io.NewSectionReader(f, l.off, 1<<62))
	if err != nil {
		return l.open != nil, false
	}
	end := bytes.LastIndexByte(data, '\n')
	if end < 0 {
		return l.open != nil, false
	}
	for _, line := range bytes.Split(data[:end], []byte{'\n'}) {
		if !bytes.Contains(line, []byte(`"turn.prompt"`)) && !bytes.Contains(line, []byte(`"turn.ended"`)) {
			continue
		}
		var rec kimiTurnRecord
		if json.Unmarshal(line, &rec) != nil || rec.AgentID != "main" || len(rec.TurnID) == 0 {
			continue
		}
		switch rec.Type {
		case "turn.prompt":
			l.open = rec.TurnID
		case "turn.ended":
			if bytes.Equal(rec.TurnID, l.open) {
				l.open = nil
			}
		}
	}
	l.off += int64(end) + 1
	return l.open != nil, true
}

// running reports whether a main-agent turn is open now.
func (l *kimiTurnLedger) running() bool {
	open, _ := l.poll()
	return open
}

// errKimiPromptUnsent: the prompt was stopped while it waited, before anything was sent.
var errKimiPromptUnsent = errors.New("kimi prompt stopped before it was sent")

// waitKimiOwnTurn waits until no turn is open on the main agent's wire, or until the wire has been
// quiet for kimiForeignTurnWait with a turn still open, and says how long it waited. While Kimi
// keeps appending records to the wire, the quiet timer resets so an active own turn is never cut
// short at a fixed wall-clock cap. errKimiPromptUnsent when unsent closes first (an interrupt); the
// context's error, or the engine's closing, end the wait the way they end a sent prompt's.
func waitKimiOwnTurn(ctx context.Context, done, unsent <-chan struct{}, turns *kimiTurnLedger) (time.Duration, error) {
	began := time.Now()
	lastActivity := began
	for {
		open, advanced := turns.poll()
		if !open {
			return time.Since(began), nil
		}
		if advanced {
			lastActivity = time.Now()
		}
		if time.Since(lastActivity) >= kimiForeignTurnWait {
			return time.Since(began), nil
		}
		select {
		case <-unsent:
			return time.Since(began), errKimiPromptUnsent
		case <-done:
			return time.Since(began), fmt.Errorf("kimi acp closed")
		case <-ctx.Done():
			return time.Since(began), ctx.Err()
		case <-time.After(kimiForeignTurnPoll):
		}
	}
}
