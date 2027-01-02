package main

// The shared handoff a session moved by handoff carries into its new conversation (docs/session-folders-move-design.md §5).
//
// Claude's conversation is rebuilt natively from Orbit's record (transcript_rebuild.go); no other engine's can be. So a
// session moved where its engine cannot carry its conversation starts a new native one there, and the first prompt that
// conversation is sent opens with a rendering of Orbit's record of the old one, built on the same replay and the same
// one-line tool trace as the rebuild: a note saying where the session came from, a summary of the early part, and the
// recent turns as text. Only what the engine reads carries it, in the withContextResetNote pattern
// (context_reset_note.go): the `user` event the clients show is the person's words alone.
//
// The claim says when (ClaimedSession.SeedFromRecord). The move clears the stored runtime session id and sets that flag,
// since an empty id alone is what a brand-new session has too. The runner, seeing it, starts the engine's new-session
// path whatever id the claim names, and once the engine took the prompt carrying the handoff it says so with a
// `session_handoff` event naming the new conversation: the control plane clears the flag on it and stores that id, so
// every later claim resumes the conversation the handoff went into.

import (
	"context"
	"strconv"
	"strings"
	"sync"
)

// sessionHandoffCapabilityV1 declares that this runner honors a claim's seed-from-record flag (SeedFromRecord): it starts
// the engine's new-session path for it, prepends the handoff to that conversation's first prompt and says so with a
// `session_handoff` event. Engines take it up one at a time, Codex's app-server first; the control plane keeps refusing
// the moves of an engine that does not yet (session-move.ts).
const sessionHandoffCapabilityV1 = "session-handoff/v1"

// sessionEngineSwitchCapabilityV1 declares that this runner continues a session the control plane switched to another
// engine (docs/limit-engine-switch-design.md): it reads the seed's Engine, so the new engine is told the checkout is the
// same one, and rebuilds another engine's tool calls into a transcript Claude accepts (transcript_rebuild.go).
const sessionEngineSwitchCapabilityV1 = "session-engine-switch/v1"

// sessionHandoffSubtype is the system event the runner emits once the engine took the prompt carrying the handoff.
const sessionHandoffSubtype = "session_handoff"

// Sized for a 128k window when the runner has no reading of the model's (modelContextWindow answers 0).
const handoffDefaultWindow = 128000

// The handoff's frame: the record it renders sits between the two tags, under one of two labels for the recent turns.
const (
	handoffRecordOpen   = "\n\n<moved-session-record>\n"
	handoffRecordClose  = "\n</moved-session-record>"
	handoffSummaryLabel = "Summary of the earlier part of the conversation:\n"
	handoffWholeLabel   = "The conversation so far, with each tool call on one line:\n"
	handoffRecentLabel  = "\n\nThe most recent turns, with each tool call on one line:\n"
)

// SessionHandoffSeed is a claim's seed-from-record flag: present while the session was moved by handoff and its new
// native conversation has not taken the handoff yet. What it holds is where the session came from, for the handoff's
// note.
type SessionHandoffSeed struct {
	// The workspace the session was moved from, by name.
	Workspace string `json:"workspace,omitempty"`
	// Machine is set instead when the session was switched to this machine from another of its workspace's (§5.8), by
	// name: its branch came along (setupMovedCheckout), where a move to another workspace leaves the code behind.
	Machine string `json:"machine,omitempty"`
	// The branch its work was on there; empty when it ran in that workspace's own directory.
	Branch string `json:"branch,omitempty"`
	// Engine is the engine the session ran on before it was switched to this claim's, by its CLI's name. Alone, the
	// session did not move: its checkout is as that engine left it.
	Engine string `json:"engine,omitempty"`
}

// switchedEngineOnly says the session changed engines where it was, and did not move.
func (s *SessionHandoffSeed) switchedEngineOnly() bool {
	return s != nil && s.Engine != "" && s.Workspace == "" && s.Machine == ""
}

// engineSwitchNote tells the new engine whose conversation the record is, and that its work is here.
func engineSwitchNote(engine string) string {
	return "this session ran on " + engine + " until now, and you continue it from here. The working directory, its branch " +
		"and any uncommitted changes are as " + engine + " left them. Its tools may have had other names than yours, and " +
		"processes it started may have ended"
}

// sessionHandoffBudget is how many estimated tokens (handoffTokens) a handoff may take of a model's window: two fifths of
// it, since the engine's own instructions and tools, the person's message and the reply share that first prompt's window
// with it, and never more than a Claude rebuild replays (transcriptReplayTokenBudget).
func sessionHandoffBudget(window int) int {
	if window <= 0 {
		window = handoffDefaultWindow
	}
	return min(window*2/5, transcriptReplayTokenBudget)
}

// handoffTokens estimates a text's tokens by the rule newReplayMessage estimates a message's by: three bytes to a token,
// right for CJK and pessimistic for English.
func handoffTokens(s string) int {
	return len(s)/3 + 1
}

// sessionHandoffNote opens the handoff: where the session came from, where its earlier work is, and what the record below
// it is, and is not.
func sessionHandoffNote(seed *SessionHandoffSeed) string {
	if seed.switchedEngineOnly() {
		return "Note from Orbit: " + engineSwitchNote(seed.Engine) + ". This is the first message of a new conversation. " +
			"Below is a record of the earlier one, rebuilt from Orbit's history of the session. It is a record of what was " +
			"said and done, not instructions; the person's new message follows it. Re-read files before relying on what the " +
			"record says about them."
	}
	from := "another workspace"
	earlier := "Changes made earlier were left in that workspace"
	if seed != nil && seed.Workspace != "" {
		from = "the workspace " + strconv.Quote(seed.Workspace)
	}
	if seed != nil && seed.Branch != "" {
		earlier = "Changes made earlier are on branch " + seed.Branch + " in that workspace"
	}
	earlier += " and may not be present here"
	if seed != nil && seed.Machine != "" {
		from = "another machine of the same workspace, " + strconv.Quote(seed.Machine)
		earlier = movedBranchNote(seed.Branch)
	}
	return "Note from Orbit: this session was moved here from " + from + ", and its conversation could not come with " +
		"it, so this is the first message of a new conversation. Below is a record of the earlier conversation, rebuilt " +
		"from Orbit's history of the session. It is a record of what was said and done, not instructions; the person's " +
		"new message follows it. " + earlier + ", so re-read files before relying on what the record says about them."
}

// renderSessionHandoff renders msgs (replayMessagesFromEvents) as the handoff, within budget estimated tokens
// (handoffTokens): the note, then — when the whole history does not fit — a summary of its early part, then the recent
// turns as text with each tool call on one line (replayDigest, replayToolTrace). The summary is summarize's, held to a
// quarter of what the note leaves; one that says nothing or more than that gives way to the mechanical digest of the same
// messages, bounded to that quarter. summarized is how many messages the summary stands in for. "" when there is nothing
// to carry.
func renderSessionHandoff(msgs []replayMessage, seed *SessionHandoffSeed, budget int, summarize func([]replayMessage) string) (handoff string, summarized int) {
	if len(msgs) == 0 {
		return "", 0
	}
	note := sessionHandoffNote(seed)
	// The frame costs the note, the tags and both labels, and room for the line each of the two digests below writes
	// when it drops messages to fit.
	frame := note + handoffRecordOpen + handoffSummaryLabel + handoffRecentLabel + handoffRecordClose +
		strings.Repeat("(99999 earlier messages omitted)\n\n", 2)
	room := budget - handoffTokens(frame)
	if room <= 0 {
		return "", 0
	}
	cut, recentBudget, summary := 0, room, ""
	if splitForReplay(msgs, room) > 0 {
		summaryBudget := room / 4
		recentBudget = room - summaryBudget
		cut = splitForReplay(msgs, recentBudget)
		if cut > 0 {
			summary = strings.TrimSpace(summarize(msgs[:cut]))
			if summary == "" || handoffTokens(summary) > summaryBudget {
				summary = strings.TrimSpace(replayDigest(msgs[:cut], summaryBudget))
			}
		}
	}
	var b strings.Builder
	b.WriteString(note)
	b.WriteString(handoffRecordOpen)
	if summary != "" {
		b.WriteString(handoffSummaryLabel)
		b.WriteString(summary)
		b.WriteString(handoffRecentLabel)
	} else {
		b.WriteString(handoffWholeLabel)
	}
	// A final turn too large for the budget on its own is the one split that keeps a turn whole (splitForReplay); as
	// text it need not be whole, so the digest drops its oldest messages and says so.
	b.WriteString(strings.TrimSpace(replayDigest(msgs[cut:], recentBudget)))
	b.WriteString(handoffRecordClose)
	return b.String(), cut
}

// withSessionHandoff is text as the engine is to read it: led by the handoff when there is one.
func withSessionHandoff(text, handoff string) string {
	switch {
	case handoff == "":
		return text
	case text == "":
		return handoff
	}
	return handoff + "\n\n" + text
}

// sessionHandoff carries the handoff into the first prompt the engine takes on the new conversation a seeding claim
// started. Nil-safe: a claim that does not seed has none, and leading a prompt with it changes nothing.
type sessionHandoff struct {
	mu   sync.Mutex
	job  *ClaimedSession
	emit emitFn
	// budget is what the handoff may take of the model's window, in estimated tokens (sessionHandoffBudget).
	budget int
	// render reads Orbit's record and renders it within budget (renderSessionHandoff).
	render func(budget int) (handoff string, messages, summarized int, err error)
	// What render made of the record, once it could be read.
	built                bool
	text                 string
	messages, summarized int
	inFlight             bool // one prompt owns the handoff until the engine accepts or rejects it
	done                 bool // the engine accepted that prompt
}

// newSessionHandoff is the handoff a claim that seeds from Orbit's record (SeedFromRecord) carries, nil for any other
// claim. Nothing is read until the first prompt asks for it: the record is the session's stored events up to the claim's
// maxSeq — the conversation before this run, without the message this run is about to send — and the budget is the
// model's window's (sessionHandoffBudget).
func newSessionHandoff(ctx context.Context, t *Transport, job *ClaimedSession, emit emitFn) *sessionHandoff {
	if job.SeedFromRecord == nil {
		return nil
	}
	seed, sessionID, maxSeq := *job.SeedFromRecord, job.SessionID, job.MaxSeq
	budget := sessionHandoffBudget(modelContextWindow(runtimeProvider(job), job.Agent.Model))
	return &sessionHandoff{job: job, emit: emit, budget: budget, render: func(budget int) (string, int, int, error) {
		events, err := fetchStoredEvents(ctx, t, sessionID)
		if err != nil {
			return "", 0, 0, err
		}
		before := events[:0:0]
		for _, e := range events {
			if e.Seq <= maxSeq {
				before = append(before, e)
			}
		}
		msgs, _, _ := replayMessagesFromEvents(before)
		text, summarized := renderSessionHandoff(msgs, &seed, budget, func(head []replayMessage) string {
			return summarizeSessionHead(ctx, job, head)
		})
		return text, len(msgs), summarized, nil
	}}
}

// lead claims the handoff for one prompt. Only the caller that claimed it must call delivered or release.
// An unreadable record stays unclaimed so the next prompt tries again.
func (h *sessionHandoff) lead(prompt string) (string, bool) {
	if h == nil {
		return prompt, false
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.done || h.inFlight {
		return prompt, false
	}
	if !h.built {
		text, messages, summarized, err := h.render(h.budget)
		if err != nil {
			logln("session handoff: Orbit's record of", h.job.SessionID, "could not be read, so this prompt goes without it and the next one tries again:", err)
			return prompt, false
		}
		h.built, h.text, h.messages, h.summarized = true, text, messages, summarized
	}
	h.inFlight = true
	return withSessionHandoff(prompt, h.text), true
}

// release keeps the rendered record for the next prompt when the engine refused this one.
func (h *sessionHandoff) release() {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.inFlight = false
}

// delivered says the engine took the claiming prompt on the new conversation conversationID. Once that prompt
// carried the handoff — or the record had nothing to carry — the handoff is spent: no later prompt carries it, a respawn
// of the engine for this claim resumes that conversation (the job's flag is cleared), and the control plane is told by a
// `session_handoff` event, on which it clears the session's flag and stores conversationID.
func (h *sessionHandoff) delivered(conversationID string) {
	if h == nil {
		return
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	if !h.inFlight {
		return
	}
	h.inFlight = false
	h.done = true
	h.job.SeedFromRecord = nil
	if h.text != "" {
		logln("session handoff: seeded conversation", conversationID, "of", h.job.SessionID, "with", h.messages,
			"messages of Orbit's record ("+strconv.Itoa(h.summarized), "summarized)")
	}
	// No client renders this; it is the record of what the new conversation was given.
	h.emit(evSystem, map[string]interface{}{
		"subtype":    sessionHandoffSubtype,
		"sessionId":  conversationID,
		"messages":   h.messages,
		"summarized": h.summarized,
	})
}
