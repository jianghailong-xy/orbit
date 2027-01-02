package main

import (
	"bufio"
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

const maxRespawns = 3

// claudeStdoutMaxTokenSize caps one JSON line from Claude's stdout. Overridden in
// tests to trigger bufio.ErrTooLong with a small frame.
var claudeStdoutMaxTokenSize = 16 * 1024 * 1024

func coordinatorContextBoundaryEvent(eventType string, payload map[string]interface{}) bool {
	if eventType != evSystem {
		return false
	}
	subtype, _ := payload["subtype"].(string)
	return subtype == "compact_boundary" || subtype == "compact_summary" ||
		subtype == "context_compacted" || payload["compactMetadata"] != nil
}

// coordinatorContextFlushBarrier orders the one event that invalidates coordinator context
// ahead of the turn acknowledgement that may dequeue the next message. Generations, rather than
// a boolean, matter because another compaction can be emitted while an earlier /events request is
// in flight.
type coordinatorContextFlushBarrier struct {
	observed atomic.Uint64
	flushed  atomic.Uint64
}

func (b *coordinatorContextFlushBarrier) mark() {
	b.observed.Add(1)
}

func (b *coordinatorContextFlushBarrier) flush(
	ctx context.Context,
	flushEvents func(context.Context) error,
) error {
	for {
		target := b.observed.Load()
		if target <= b.flushed.Load() {
			return nil
		}
		if err := flushEvents(ctx); err != nil {
			return err
		}
		b.flushed.Store(target)
		// A second compaction may have arrived while the first batch was in flight. Loop so
		// turn-complete can never open the next inbox turn ahead of that newer boundary.
	}
}

func (b *coordinatorContextFlushBarrier) markFlushedThrough(target uint64) {
	for {
		current := b.flushed.Load()
		if current >= target || b.flushed.CompareAndSwap(current, target) {
			return
		}
	}
}

func (b *coordinatorContextFlushBarrier) beforeTurnComplete(
	ctx context.Context,
	flushEvents func(context.Context) error,
	turnComplete func(context.Context) (string, error),
) (string, error) {
	// CURRENT_WORK terminalization treats an acknowledged USER/USER_DELIVERY receipt as the
	// runtime ACK. Flush every ordinary batch before completion, not only compaction batches: a
	// Claude/Codex acknowledgement can otherwise remain in the 250ms buffer while the target's
	// completion commits FAILED for the very same receipt.
	target := b.observed.Load()
	if err := flushEvents(ctx); err != nil {
		return "", err
	}
	b.markFlushedThrough(target)
	// A compaction may have been emitted while that request was in flight. Drain every newer
	// generation before the completion opens the next turn.
	if err := b.flush(ctx, flushEvents); err != nil {
		return "", err
	}
	return turnComplete(ctx)
}

// sessionEventBuffer is what a session's emitters have emitted and its flush has not taken yet. An event takes its seq
// and its place in the buffer in one step, under one lock: with the seq taken under a lock of its own and the append
// under another, two emitters (the stdout reader, background output, a suggestion, a steer) could buffer their events
// swapped, and the runner link's ingest and gateway refuse a batch whose seqs do not count up by one
// (EVENT_BATCH_MALFORMED), and sending it again does not change it.
type sessionEventBuffer struct {
	mu sync.Mutex
	// next is the seq the next buffered event takes.
	next   int
	events []RunEvent
	// position counts every event emitted, whatever became of it: a live event or a noise ping takes no seq, and what
	// follows a turn's end is still news to that turn's suggestion (requestOrbitSuggestion).
	position int
	// clock times reasoning (thinking_clock.go). It sees events in the order they are buffered.
	clock *thinkingClock
	// link is the session's event stream on the runner link (link_events.go), nil on a transport with no link; provider
	// names the engine the session runs on; soon, when set, is told of a boundary event, for the flush to hand it over
	// at once.
	link     *linkEventStream
	provider func() string
	soon     chan struct{}
}

// add takes one emitted event. It is numbered and buffered, unless over the link it takes no seq: a live event, a noise
// ping, or a progress report that took an unsent one's place (link_events_kind.go). buffered, when it is, is called
// under the same lock, with the event as buffered. add returns the event's position.
func (b *sessionEventBuffer) add(turnID, eventType string, payload map[string]interface{}, buffered func(RunEvent)) int {
	now := time.Now()
	b.mu.Lock()
	defer b.mu.Unlock()
	payload = b.clock.observe(eventType, payload, now)
	b.position++
	if b.link != nil {
		var fate linkEventFate
		fate, payload = b.link.emitted(turnID, eventType, payload, now, b.provider())
		if fate != linkDurable || b.link.mergeProgress(b.events, b.next-1, turnID, eventType, payload) {
			return b.position
		}
		b.next = b.link.numberFrom(b.next)
	}
	ev := RunEvent{Seq: b.next, Type: eventType, TS: nowISO(), TurnID: turnID, Payload: payload}
	b.next++
	b.events = append(b.events, ev)
	if b.link != nil {
		// What it ends of the live stream goes ahead of it, and what follows it waits for it; a boundary goes without
		// waiting for the flush's next tick (link_events_live.go, link_events_kind.go).
		b.link.durableNumbered(ev.Seq, eventType, payload)
		if linkBoundaryEvent(eventType, payload) && b.soon != nil {
			select {
			case b.soon <- struct{}{}:
			default:
			}
		}
	}
	if buffered != nil {
		buffered(ev)
	}
	return b.position
}

// take is everything buffered, which the buffer no longer holds.
func (b *sessionEventBuffer) take() []RunEvent {
	b.mu.Lock()
	defer b.mu.Unlock()
	taken := b.events
	b.events = nil
	return taken
}

// restore puts back what a flush took and could not send, ahead of what was buffered since.
func (b *sessionEventBuffer) restore(rest []RunEvent) {
	if len(rest) == 0 {
		return
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	b.events = append(rest, b.events...)
}

// at is the position of the newest event emitted.
func (b *sessionEventBuffer) at() int {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.position
}

// Wait between crash respawns, escalating with the attempt number (5s, 10s, 15s at the
// cap of 3). Long enough to outlast a transient hiccup, short enough not to park the
// user's turn behind a dead engine.
var crashRespawnBackoff = 5 * time.Second

// Consecutive 500s on the same event batch before it is given up as unacceptable. Retries cap at
// idempotentRetryMaxDelay, so this is roughly a minute of a server that keeps throwing — far
// longer than a deploy (which fails the connection or answers 502, neither of which counts here)
// and far shorter than forever.
const maxEventFlushServerRejections = 30

// The most one /events request carries. A flush used to post everything buffered as one request,
// and the control plane parses a body of up to 10 MB (main.ts; its gateways allow 30): an imported
// transcript replayed in one go, or a buffer that grew while the control plane was unreachable, was
// refused whole with a 413 that no retry clears. Well under the limit, so a slow uplink still lands
// each request inside postEvents' timeout.
const maxEventBatchBytes = 2 << 20

// eventBatchLen is how many of events, from the first, the next /events request carries: as many as
// keep its body within maxBytes, and never fewer than one — an event larger than that on its own is
// still sent, alone, where its refusal holds up nothing else that was buffered with it.
func eventBatchLen(events []RunEvent, maxBytes int) int {
	// The request around the events: braces, field names and the lease owner, a UUID.
	size := len(`{"leaseOwner":"00000000-0000-0000-0000-000000000000","events":[]}`)
	for i, e := range events {
		raw, _ := json.Marshal(e)
		size += len(raw) + 1 // the event and the comma after it
		if i > 0 && size > maxBytes {
			return i
		}
	}
	return len(events)
}

func isCriticalDeliveryAcknowledgement(event RunEvent) bool {
	if event.Type != evUser && event.Type != evUserDelivery {
		return false
	}
	delivery, _ := event.Payload["delivery"].(string)
	return delivery == string(deliveryAcknowledged)
}

// A general transcript batch may be dropped after a sustained poison-row 500 so later output can
// continue. A CURRENT_WORK engine-read acknowledgement is different: turn-complete relies on its
// durability to decide FAILED versus delivered. If such a batch reaches the rejection ceiling,
// keep a sticky fence even after the in-memory queue is empty. Every later flush (especially the
// ACK-before-complete barrier) returns the same error, so an empty buffer can never masquerade as a
// successful proof. Runner teardown then leaves the control plane's receipt UNCONFIRMED.
type criticalEventFlushFence struct {
	mu  sync.Mutex
	err error
}

func (f *criticalEventFlushFence) recordDropped(events []RunEvent, cause error) error {
	critical := false
	for _, event := range events {
		if isCriticalDeliveryAcknowledgement(event) {
			critical = true
			break
		}
	}
	if !critical {
		return cause
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.err == nil {
		f.err = fmt.Errorf("CURRENT_WORK delivery acknowledgement could not be persisted: %w", cause)
	}
	return f.err
}

func (f *criticalEventFlushFence) check() error {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.err
}

// Whether a failed event flush is worth replaying, counting sustained server rejections through
// serverRejections.
//
// A 500 means the control plane received the batch and its own handler threw. Unlike a network
// error or the 502/503 of a restarting apiserver, that verdict does not change on replay — and
// the event buffer is strictly ordered, so a batch the server will never accept parks every
// later event for the session behind it. Not hypothetical: one tool_result carrying a NUL (an
// agent read a binary file) was refused by Postgres, and with no ceiling here the flush replayed
// it for 14 hours while the transcript sat frozen and neither side logged a word. Past the
// ceiling the caller drops the batch: losing it costs a slice of transcript, keeping it costs
// the rest of the session.
func eventFlushRetryPolicy(serverRejections *int) func(error) bool {
	return func(err error) bool {
		if !isRetryableTransportError(err) {
			return false
		}
		if !isTransportHTTPStatus(err, http.StatusInternalServerError) {
			// Anything that can clear on its own (a restart, a timeout, a throttle) is retried as
			// before, and is evidence that this batch is not the problem.
			*serverRejections = 0
			return true
		}
		*serverRejections++
		return *serverRejections < maxEventFlushServerRejections
	}
}

const (
	leaseActivationTimeout    = 20 * time.Second
	terminalEventFlushTimeout = 5 * time.Second
	finalizeRunShutdownGrace  = 20 * time.Second
)

// finalLeaseReleaseTimeout bounds one release of an inbox generation (retirePendingGeneration). A variable only so a
// test can shorten it: the release that follows an engine's stop is sent again past it for as long as the control plane
// cannot be reached (retireStoppedGeneration).
var finalLeaseReleaseTimeout = 10 * time.Second

// eventFlushShutdownGrace is what the final event flush is given past the turn drain and the
// lease releases once the runner has begun to stop. A variable only so a test can scale it down
// together with bgDrainWaitCap, the drain staying the longer of the two.
var (
	eventFlushShutdownGrace   = 20 * time.Second
	shutdownSupervisorTimeout = hostStopBudget.envelope
)

func newLeaseGeneration() (string, error) {
	var id [16]byte
	if _, err := rand.Read(id[:]); err != nil {
		return "", err
	}
	id[6] = (id[6] & 0x0f) | 0x40 // UUID v4
	id[8] = (id[8] & 0x3f) | 0x80 // RFC 4122 variant
	return fmt.Sprintf("%x-%x-%x-%x-%x", id[0:4], id[4:6], id[6:8], id[8:10], id[10:16]), nil
}

// mcpToolTimeoutMs is the largest per-server MCP tool timeout claude accepts (~24.8
// days), which is as close to "never" as its config allows. Setting it raises BOTH of
// claude's limits for that server: the idle timeout (no response or progress; 30 min
// by default on stdio) and the hard wall-clock cap. It has to be a large number rather
// than a disabling 0 — claude silently drops any timeout below 1000ms and falls back
// to those same defaults, so 0 would look configured while changing nothing.
const mcpToolTimeoutMs = 2147483647

const (
	providerClaude      = "claude"
	providerCodex       = "codex"
	providerKimi        = "kimi"
	providerOpenCode    = "opencode"
	providerAntigravity = "antigravity"
	providerCursor      = "cursor"
)

// runInteractiveSession drives a long-lived `claude` process for an interactive
// session (Route B): it pulls user turns from the per-run inbox, feeds them over
// stdin as stream-json, streams events back, acks each turn via /turn-complete,
// and respawns with --resume on an unexpected crash. It finalizes the run on exit.
// sessionMeta is written to the scratch directory so `orbit resume` can find
// the claude session UUID and work directory without querying the server.
type sessionMeta struct {
	Provider            string `json:"provider,omitempty"`
	SessionUUID         string `json:"sessionUuid"`
	RuntimeSessionID    string `json:"runtimeSessionId,omitempty"`
	CodexStateLayout    string `json:"codexStateLayout,omitempty"`
	CodexStatePartition string `json:"codexStatePartition,omitempty"`
	CodexStateHome      string `json:"codexStateHome,omitempty"`
	// ClaudeConfigDir is the CLAUDE_CONFIG_DIR this session runs with when it is not the one the
	// runner's own environment resolves — a session on one of the machine's Claude accounts. Where
	// it is written is where the CLI keeps that conversation's transcript, so it is what every
	// reader of the session's transcripts has to resolve through, and what a removal refuses to
	// delete while the session is running.
	ClaudeConfigDir string `json:"claudeConfigDir,omitempty"`
	// AntigravityGoogleDir is the Gemini directory of the added Antigravity account this session runs
	// on (antigravitySessionGoogleDirToRecord): what a removal of that account refuses to take while
	// the session is running. Empty on Default.
	AntigravityGoogleDir string `json:"antigravityGoogleDir,omitempty"`
	// KimiCodeHome is the KIMI_CODE_HOME of the added Kimi account this session runs on
	// (kimiSessionHomeToRecord): where its conversation is kept, so where `orbit resume` looks for it,
	// and what a removal of that account refuses to take while the session is running. Empty on
	// Default. A session moved to another account keeps the one it ran on here until its engine starts
	// on the new one, its conversation carried there first (writeKimiSessionMeta).
	KimiCodeHome string `json:"kimiCodeHome,omitempty"`
	// CursorAccountDir is the directory of the added Cursor CLI account this session borrows its login
	// from (cursorSessionAccountDirToRecord): what a removal of that account refuses to take while the
	// session is running. Empty on Default, and on a key.
	CursorAccountDir string `json:"cursorAccountDir,omitempty"`
	// CursorIdentity is the credential a Cursor CLI session's conversation was opened on
	// (cursorCredentialIdentity): an account's id, or a key's or a token's fingerprint, never the key or
	// the token. A process that would continue the conversation on another is refused before it starts
	// (cursorIdentityRefusal); one that opens or loads it records the one it runs on (writeCursorSessionMeta).
	CursorIdentity string `json:"cursorIdentity,omitempty"`
	WorkDir        string `json:"workDir"`
	// PreviousWorkDir is the WorkDir before the last write that changed it: where a session moved
	// to another of this machine's workspaces last ran, and so where its Claude conversation is
	// (carryMovedClaudeConversation). Each run records its own WorkDir before its engine starts.
	PreviousWorkDir string `json:"previousWorkDir,omitempty"`
	// ArrivedWithHistory marks a session whose conversation had already run when this machine first
	// recorded it: it was moved here from another runner, which is all a rebuild can learn of that
	// (movedSessionNote).
	ArrivedWithHistory bool   `json:"arrivedWithHistory,omitempty"`
	Title              string `json:"title"`
	// NoMachineLogin is ClaimedSession.NoMachineLogin, for what is written for the session by its id
	// (sessionCommitMessage).
	NoMachineLogin bool `json:"noMachineLogin,omitempty"`
	// NoMachineSetup is ClaimedSession.NoMachineSetup, for `orbit resume` to find an OpenCode conversation by.
	NoMachineSetup bool `json:"noMachineSetup,omitempty"`
}

func runtimeProvider(job *ClaimedSession) string {
	p := strings.ToLower(strings.TrimSpace(job.Provider))
	if p == "" {
		p = strings.ToLower(strings.TrimSpace(job.Agent.Provider))
	}
	switch p {
	case providerCodex, providerKimi, providerOpenCode, providerAntigravity, providerDsh, providerCursor, providerGrok, providerPi:
		return p
	}
	return providerClaude
}

func syncJobProvider(job *ClaimedSession) {
	p := runtimeProvider(job)
	job.Provider = p
	if job.Agent.Provider == "" {
		job.Agent.Provider = p
	}
	if p == providerClaude && job.RuntimeSessionID == "" {
		job.RuntimeSessionID = job.SessionUUID
	}
}

// firstSpawnFor reports whether this spawn opens claude's conversation (--session-id) or
// continues one that already exists (--resume).
func firstSpawnFor(job *ClaimedSession) bool {
	// A revived session's conversation exists even when Orbit has stored nothing for it: a
	// transcript import writes that file with no engine having run at all.
	if job.Resume {
		return false
	}
	// A reclaim USUALLY means an engine already opened the conversation. Not always: reclaim
	// also covers a claim whose HTTP response was lost after the server had already flipped the
	// row PENDING -> RUNNING (reclaimMissingSessions), and no engine ever spawned for that one.
	// No machine holds a conversation under its id, so --resume dies with "No conversation found
	// with session ID" and the user's first message is never answered. MaxSeq — the events Orbit
	// has stored for the session — is 0 for exactly that reclaim and non-zero once an engine has
	// run, so the distinction needs no new field from the server.
	if job.Reclaimed {
		return job.MaxSeq == 0
	}
	return true
}

// runtimeSessionIDMu guards ClaimedSession.RuntimeSessionID where one goroutine writes it while
// others read it. claude's stdout reader records the id off every result (setRuntimeSessionID),
// while the same session's inbox poller, a withdrawal and a write receipt settle turns on
// goroutines of their own, each completion carrying the id (currentRuntimeSessionID). A string
// read beside an unguarded write can come back torn: one id's pointer with another's length.
var runtimeSessionIDMu sync.Mutex

// setRuntimeSessionID records the id the engine runs the conversation under, where other
// goroutines of the session may be reading it (runtimeSessionIDMu).
func setRuntimeSessionID(job *ClaimedSession, id string) {
	runtimeSessionIDMu.Lock()
	job.RuntimeSessionID = id
	runtimeSessionIDMu.Unlock()
}

func currentRuntimeSessionID(job *ClaimedSession) string {
	runtimeSessionIDMu.Lock()
	id := job.RuntimeSessionID
	runtimeSessionIDMu.Unlock()
	if id != "" {
		return id
	}
	if runtimeProvider(job) == providerClaude {
		return job.SessionUUID
	}
	return ""
}

// moveIdleSessionToItsAccount is what a reload does for a session it finds idle, besides leaving it
// cold: an account switch carries its conversation now, as its next spawn would, so the account it
// left can be removed while it waits for its next message (2026-11-16). Each engine moves the way its
// own spawn does, and records the new account only once the conversation is there. A reload that did
// not switch accounts finds nothing to carry. Antigravity keeps no conversation in an account and
// records its new one as it retires agy (runAntigravitySessionProcess).
func moveIdleSessionToItsAccount(job *ClaimedSession, execDir, scratch string) {
	switch runtimeProvider(job) {
	case providerClaude:
		moveIdleClaudeConversation(job, execDir, scratch)
	case providerCodex:
		if moved, err := moveCodexThreadToClaimedAccount(job, scratch, execDir); err != nil {
			logln("codex session", job.SessionID, "stays on its account: moving its thread failed:", err)
		} else if moved {
			logln("codex session", job.SessionID, "moved to the account it was switched to")
		}
	case providerKimi:
		moveIdleKimiConversation(job, execDir, scratch)
	}
}

func writeSessionMeta(scratch string, job *ClaimedSession, execDir string) {
	writeSessionMetaRecord(scratch, job, execDir, "", "", "", false, false, "")
}

// writeClaudeSessionMeta records the account a Claude engine has actually started on. A generic
// write before that start keeps the previous account so removing it cannot strand the conversation;
// once the new engine is running, moving to Default must clear that old account from the record.
func writeClaudeSessionMeta(scratch string, job *ClaimedSession, execDir string) {
	writeSessionMetaRecord(scratch, job, execDir, "", "", "", true, false, "")
}

// writeKimiSessionMeta is writeSessionMeta from a Kimi engine that has started in the KIMI_CODE_HOME
// its claim names, the session's conversation carried there first (carryKimiConversation): the one
// write that moves KimiCodeHome to another account.
func writeKimiSessionMeta(scratch string, job *ClaimedSession, execDir string) {
	writeSessionMetaRecord(scratch, job, execDir, "", "", "", false, true, "")
}

// writeCursorSessionMeta is writeSessionMeta from a Cursor CLI process that has opened or loaded the
// session's conversation on identity (cursorCredentialIdentity): the one write that pins it there.
func writeCursorSessionMeta(scratch string, job *ClaimedSession, execDir, identity string) {
	writeSessionMetaRecord(scratch, job, execDir, "", "", "", false, false, identity)
}

func writeSessionMetaWithCodexState(scratch string, job *ClaimedSession, execDir, layout, partition, codexHome string) {
	writeSessionMetaRecord(scratch, job, execDir, layout, partition, codexHome, false, false, "")
}

func writeSessionMetaRecord(scratch string, job *ClaimedSession, execDir, layout, partition, codexHome string, claudeStarted, kimiStarted bool, cursorIdentity string) {
	// Generic writes happen before the provider starts and on cold claims. Preserve
	// the Codex state scope learned by an earlier successful start so a resume never
	// falls back from runner-shared state to a stale legacy session directory.
	claudeDir := claudeSessionConfigDirToRecord(job, execDir)
	antigravityDir := antigravitySessionGoogleDirToRecord(job)
	kimiHome := kimiSessionHomeToRecord(job, execDir)
	cursorDir := cursorSessionAccountDirToRecord(job)
	existing := readSessionMeta(filepath.Join(scratch, "meta.json"))
	// A cold reclaim row's env is not the session's (configOnClaim): the accounts its record names stay until the
	// claim's write, so a removal meanwhile still finds the session on the account it runs on. A conversation carried
	// to another account before then (an account swap's carryHeldClaudeConversation) is recorded where it went.
	if job.configOnClaim && existing != nil {
		antigravityDir, cursorDir = existing.AntigravityGoogleDir, existing.CursorAccountDir
		if !claudeStarted {
			claudeDir = existing.ClaudeConfigDir
		}
		if !kimiStarted {
			kimiHome = existing.KimiCodeHome
		}
	}
	// A Kimi conversation stays in the account it ran on until the engine that starts on another
	// carries it there, so a write before then — a cold claim already naming the account it moves to —
	// keeps the account it is in: the one `orbit resume` has to open, and a removal has to leave alone.
	if !kimiStarted && existing != nil && existing.Provider == providerKimi && existing.RuntimeSessionID != "" &&
		runtimeProvider(job) == providerKimi {
		kimiHome = existing.KimiCodeHome
	}
	if existing != nil {
		if layout == "" {
			layout = existing.CodexStateLayout
			partition = existing.CodexStatePartition
			codexHome = existing.CodexStateHome
		}
		// Before a Claude engine starts, a claim that names Default must not erase the account
		// holding its conversation. The successful spawn below is the point that moves this
		// record; on Default its empty directory deliberately clears the old added account.
		if !claudeStarted && claudeDir == "" {
			claudeDir = existing.ClaudeConfigDir
		}
		// A Cursor CLI conversation stays on the identity it was opened on until a process of the session
		// opens or loads it on one (writeCursorSessionMeta): every write before then keeps it.
		if cursorIdentity == "" && runtimeProvider(job) == providerCursor {
			cursorIdentity = existing.CursorIdentity
		}
	}
	// The directory the session ran in before this one is kept until the session moves again.
	var previousWorkDir string
	// A machine switch is not such an arrival: it brings the branch, and has a record of its own.
	arrived := existing == nil && job.Resume && job.MaxSeq > 0 && !arrivedByMachineMove(job.SessionID)
	if existing != nil {
		arrived = existing.ArrivedWithHistory
		previousWorkDir = existing.PreviousWorkDir
		if existing.WorkDir != "" && existing.WorkDir != execDir {
			previousWorkDir = existing.WorkDir
		}
	}
	meta := sessionMeta{
		Provider:             runtimeProvider(job),
		SessionUUID:          job.SessionUUID,
		RuntimeSessionID:     currentRuntimeSessionID(job),
		CodexStateLayout:     layout,
		CodexStatePartition:  partition,
		CodexStateHome:       codexHome,
		ClaudeConfigDir:      claudeDir,
		AntigravityGoogleDir: antigravityDir,
		KimiCodeHome:         kimiHome,
		CursorAccountDir:     cursorDir,
		CursorIdentity:       cursorIdentity,
		WorkDir:              execDir,
		PreviousWorkDir:      previousWorkDir,
		ArrivedWithHistory:   arrived,
		Title:                job.Title,
		NoMachineLogin:       job.NoMachineLogin,
		NoMachineSetup:       job.NoMachineSetup,
	}
	if meta.NoMachineLogin {
		// The Commit button can still use the session checkout after its run directory is pruned.
		// Look up that checkout directly because execDir can be a subdirectory or a shared checkout.
		if gitDir, _ := checkoutGitDirs(filepath.Join(worktreesDir(), job.SessionID)); gitDir != "" {
			if err := writeFileAtomically(filepath.Join(gitDir, noMachineLoginMarker), nil, 0o600); err != nil {
				logln("session", job.SessionID, "could not record noMachineLogin in its checkout:", err)
			}
		}
	}
	if b, err := json.Marshal(meta); err == nil {
		_ = writeFileAtomically(filepath.Join(scratch, "meta.json"), b, 0o644)
	}
}

// claudeSessionConfigDirToRecord is the CLAUDE_CONFIG_DIR a session's own environment names, when
// that is not the directory the runner's own environment resolves: a session dispatched onto one of
// the machine's Claude accounts. Empty for every other session — including a claude one on Default,
// whose directory the reader resolves for itself — so the record only ever names an account.
func claudeSessionConfigDirToRecord(job *ClaimedSession, execDir string) string {
	if runtimeProvider(job) != providerClaude {
		return ""
	}
	dir, err := claudeSessionAccountDir(job.Agent.Env, execDir)
	if err != nil || dir == "" {
		return ""
	}
	if own, err := effectiveClaudeConfigDir(os.Environ(), execDir); err == nil && own == dir {
		return ""
	}
	return dir
}

func writeFileAtomically(path string, data []byte, perm os.FileMode) error {
	tmp, err := os.CreateTemp(filepath.Dir(path), "."+filepath.Base(path)+"-*.tmp")
	if err != nil {
		return err
	}
	tmpPath := tmp.Name()
	ok := false
	defer func() {
		_ = tmp.Close()
		if !ok {
			_ = os.Remove(tmpPath)
		}
	}()
	if err := tmp.Chmod(perm); err != nil {
		return err
	}
	if _, err := tmp.Write(data); err != nil {
		return err
	}
	if err := tmp.Sync(); err != nil {
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	// A Windows virus scanner holds a file just written for a moment, which refuses the rename.
	if err := retryWhileFileBusy(func() error { return os.Rename(tmpPath, path) }); err != nil {
		return err
	}
	ok = true
	return nil
}

// The optional context bounds provider-owned asynchronous completion workers.
// Synchronous provider paths omit it and retain the session-wide retry budget.
type turnCompleter func(TurnCompleteRequest, ...context.Context) error
type turnPermitWaiter func(context.Context) bool
type leaseLossHandler func(error)

type terminalTurnAck struct {
	request          TurnCompleteRequest
	permitGeneration uint64
}

// terminalTurnAckHandoff transfers one failed-turn completion from a provider
// generation to its session supervisor. A session has only one active turn, so a
// different pending turn is an invariant violation and is rejected fail-closed.
type terminalTurnAckHandoff struct {
	mu      sync.Mutex
	pending *terminalTurnAck
}

func (h *terminalTurnAckHandoff) store(req TurnCompleteRequest, permitGeneration uint64) bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.pending != nil {
		return h.pending.request.TurnID == req.TurnID && h.pending.permitGeneration == permitGeneration
	}
	h.pending = &terminalTurnAck{request: req, permitGeneration: permitGeneration}
	return true
}

func (h *terminalTurnAckHandoff) load() (terminalTurnAck, bool) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.pending == nil {
		return terminalTurnAck{}, false
	}
	return *h.pending, true
}

func (h *terminalTurnAckHandoff) clear(turnID string) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.pending != nil && h.pending.request.TurnID == turnID {
		h.pending = nil
	}
}

func terminalTurnCompleteStatus(status string) bool {
	switch status {
	case stSucceeded, stFailed, stCancelled:
		return true
	default:
		return false
	}
}

// contextUntilEither is used by control-plane handshakes that must survive a
// provider process exit, but must still stop promptly when either the session is
// cancelled or the runner begins shutting down.
func contextUntilEither(ctx, stop context.Context) (context.Context, context.CancelFunc) {
	if ctx == nil {
		ctx = context.Background()
	}
	merged, cancel := context.WithCancel(ctx)
	if stop == nil {
		return merged, cancel
	}
	stopAfter := context.AfterFunc(stop, cancel)
	return merged, func() {
		stopAfter()
		cancel()
	}
}

// contextWithStopGrace stays live during the runner's graceful drain, then
// cancels any acknowledgement still retrying when that finite budget expires.
// Before shutdown it has no deadline, so a transient outage cannot lose an ack.
func contextWithStopGrace(ctx, stop context.Context, grace time.Duration) (context.Context, context.CancelFunc) {
	if ctx == nil {
		ctx = context.Background()
	}
	graceful, cancel := context.WithCancel(ctx)
	if stop == nil {
		return graceful, cancel
	}
	stopAfter := context.AfterFunc(stop, func() {
		timer := time.NewTimer(grace)
		defer timer.Stop()
		select {
		case <-timer.C:
			cancel()
		case <-graceful.Done():
		}
	})
	return graceful, func() {
		stopAfter()
		cancel()
	}
}

// endTurnAckGrace is how long a turn's report may still be sent once its session is
// ended or cancelled. Well inside the control plane's cancel grace (two minutes,
// reaper.service.ts CANCEL_GRACE_MS), so an unreachable control plane delays the
// finalize by this much at most and never turns an honoured end into an unhonoured one.
var endTurnAckGrace = 15 * time.Second

// turnAckContext is what a turn's report is sent under. It retries for as long as the
// session lives. During runner shutdown it gets the same finite drain budget as the
// provider process, so a dead control plane cannot keep shutdown blocked forever. An
// end or cancel of the session gives it endTurnAckGrace more: the engine settles the
// turn that end interrupted as the end lands, and that report (INTERRUPTED, its turn
// count) is the only record of the turn, which the end's own cancel used to abort
// mid-send (2026-12-14: a DSH turn ended at its approval card read ANSWERED with no
// outcome). Lost ownership stops it at once: the session is another process's.
func turnAckContext(ownership, session, shutdown context.Context) (context.Context, context.CancelFunc) {
	drained, cancelDrained := contextWithStopGrace(ownership, shutdown, shutdownDrainTimeout)
	ack, cancelAck := contextWithStopGrace(drained, session, endTurnAckGrace)
	return ack, func() {
		cancelAck()
		cancelDrained()
	}
}

// Only RUNNING means the server handed the already-owned permit directly to a
// queued follow-up. Every other authoritative status means this turn no longer
// owns a permit; generation matching in sessionPool protects a newer claim.
func retainsTurnPermit(status string) bool { return status == stRunning }

// turnCompletionEndsSession reports whether reporting this turn ends the run: a failed turn
// terminalizes the Session server-side, so the runner seals event admission and drains its
// tail before saying so.
//
// A steer is the exception, and it matters more than it looks. It settles a message written
// INTO a turn that is still running — the server acks that row and touches nothing else —
// so treating its failure as the session's would seal the transcript of a run that is going
// perfectly well, and the reply the user is waiting for would simply stop appearing.
//
// An unrecognised turn kind is the same shape of exception for the same reason: the run is
// mid-conversation and in perfect health, and the only thing that failed is one instruction
// from a control plane newer than this binary. Ending the session over it would turn "your
// runner is out of date" into "your work stopped".
func turnCompletionEndsSession(req TurnCompleteRequest) bool {
	return req.Status == stFailed && req.Subtype != subtypeSteer && req.Subtype != subtypeUnknownKind
}

// subtypeUnknownKind marks the completion of an inbox turn whose kind this binary does not
// implement — the arm a half-upgraded fleet reaches, where the control plane is newer than
// some of the runners answering to it.
//
// It is reported FAILED because that is what happened: the instruction was not carried out
// and will not be. The subtype is what keeps that failure the turn's own (see above); it is
// also what a reader of the completion needs to tell "this runner is out of date" from a
// turn that ran and went wrong.
const subtypeUnknownKind = "unknown_kind"

func runInteractiveSession(t *Transport, job *ClaimedSession, ctx context.Context, shutdownCtx context.Context, execDir string, onCodexRateLimits codexRateLimitSink, pool *sessionPool, live *liveSession) {
	syncJobProvider(job)
	// Stable across warm/cold claims. The outer loop swaps `job` to the newest
	// claim payload on a cold resume while the event flusher runs concurrently.
	// Capture the immutable id so that goroutine never races that pointer swap.
	sessionID := job.SessionID
	// Non-Claude engines have no --prompt-suggestions of their own: when the control plane
	// still asks for suggestions, the guess comes from the server instead
	// (orbit_prompt_suggestion.go). Captured once, like sessionID — the fetch goroutine
	// outlives the turn that spawned it, and job's fields race the same swap.
	wantsOrbitSuggestions := job.Agent.PromptSuggestions && job.Agent.Provider != providerClaude
	scratch := runDir(sessionID)
	_ = os.MkdirAll(scratch, 0o755)
	// A newer runner process may fence this process while it is still active. Keep that
	// signal separate from a UI cancel: lost ownership must detach without finalizing.
	ownershipCtx, cancelOwnership := context.WithCancel(context.Background())
	defer cancelOwnership()
	sessionCtx, cancelSessionCtx := contextUntilEither(ctx, ownershipCtx)
	defer cancelSessionCtx()
	var ownershipLost atomic.Bool
	markOwnershipLost := func(err error) {
		if ownershipLost.CompareAndSwap(false, true) {
			logln("session lease ownership lost for", sessionID+":", err)
			cancelOwnership()
		}
	}
	// The runner link gave up the session's events (errLinkEventsAbandoned, link_events.go): the control plane kept
	// refusing them, or the runner had no room left to hold them. That ends the supervisor, as a lost lease does. This
	// process still owns the session, though, so it ends it, with that as its error, rather than detach or run on with a
	// transcript nothing stores. What the stream held is in the spool.
	var eventsGivenUp atomic.Pointer[error]
	markEventsGivenUp := func(err error) {
		if eventsGivenUp.CompareAndSwap(nil, &err) {
			logln("session", sessionID, "ends: its events cannot be stored:", err)
			cancelSessionCtx()
		}
	}
	// A revived claim with a rotated owner drains this supervisor before takeover.
	// Reuse the ownership-loss path so provider teardown can never finalize the
	// newly reopened control-plane Session.
	localDetach := func() {
		markOwnershipLost(fmt.Errorf("local supervisor epoch was superseded"))
	}
	if pool.installDetach(live, localDetach) {
		localDetach()
	}
	// A session the control plane released for a replacement run (detachExpectedForRelease) keeps its work: deferred
	// here, first, so it runs last, once the engine and everything this supervisor started have stopped, and before the
	// caller's pool.finish lowers the worktree fence. A takeover's detach commits nothing.
	defer func() {
		if !pool.releasedOnDetach(live) {
			return
		}
		saveReleasedWorkLogged(sessionID, job.WT)
	}()
	eventCtx, cancelEventCtx := contextWithStopGrace(
		ownershipCtx,
		shutdownCtx,
		shutdownDrainTimeout+2*finalLeaseReleaseTimeout+eventFlushShutdownGrace,
	)
	defer cancelEventCtx()

	noteConversationRanElsewhere(job)
	// Persist enough metadata for `orbit resume` to work offline.
	writeSessionMeta(scratch, job, execDir)

	// Session-scoped, monotonic event seq that survives respawn. Continues from the
	// server's high-water mark so post-respawn events don't collide (skipDuplicates).
	seq := job.MaxSeq + 1
	// The session's event stream on the runner link (link_events.go). Its durable events go there
	// and its live events to the live stream; what an earlier supervisor, or the process before
	// this one, left unacknowledged in it goes first, and numbering continues after that. For a
	// session older than link mode the claim's MaxSeq and a Welcome's durable_seq stop at
	// different places, and numbering takes the later of every one. Nil on a transport with no
	// link: only the session loops' unit tests run on one.
	var linkStream *linkEventStream
	if streams := t.eventStreams(); streams != nil {
		linkStream = streams.open(sessionID)
		defer linkStream.release()
		seq = linkStoredSeqAfterTakeover(sessionCtx, t, sessionID, linkStream.firstSeq(seq))
	}
	// The turn completions this supervisor sends, kept on disk until the control plane answers them;
	// those an earlier process kept go before this supervisor's first inbox fetch (turn_complete_journal.go).
	completions := newTurnCompletions(t, sessionID)
	// The engine the session runs on, for the one event the link carries it with (linkEventFateOf).
	// Kept apart from job, which the outer loop swaps on a cold resume while the emitters run.
	var engineProvider atomic.Value
	engineProvider.Store(runtimeProvider(job))
	streamStart := newTurnStreamStart(linkStream != nil, func() string { return engineProvider.Load().(string) })

	// turnId of the message currently being processed; stamped onto every emitted
	// event so output is attributable to the conversation_turn that produced it.
	// "" for session-level events (claude system init, resumed, stderr). Turns are
	// strictly serialized server-side, so a single tracked value suffices.
	var curTurnMu sync.Mutex
	curTurn := ""
	setTurn := func(id string) {
		curTurnMu.Lock()
		changed := id != "" && id != curTurn
		curTurn = id
		curTurnMu.Unlock()
		if changed {
			streamStart.reset()
		}
	}

	// What of the buffer, and of a batch being posted, the control plane has not acknowledged yet:
	// the managed workload report's unflushed events (managed_sleep.go).
	backlog, dropBacklog := newEventBacklog()
	defer dropBacklog()
	// The session's emitted events, numbered and buffered for the flush in one step. How long each
	// stretch of reasoning took is written onto the block that closes it by a clock that sees them in
	// the order they are buffered (thinking_clock.go).
	eventBuf := &sessionEventBuffer{next: seq, clock: &thinkingClock{}, link: linkStream,
		provider: func() string { return engineProvider.Load().(string) }, soon: make(chan struct{}, 1)}
	// A coordinator context can be acknowledged only after its compaction boundary is durable on
	// the control plane. The provider emits and completes on different goroutines, so count under
	// the same lock that appends the event and drain every generation before /turn-complete.
	coordinatorContextBarrier := &coordinatorContextFlushBarrier{}
	emissionGate := &eventEmissionGate{}
	// What the background tailer emits goes through a gate of its own. A failed turn seals
	// emissionGate on the provider's way out, and only after that does the supervisor drain the
	// session's runner-hosted jobs: the drain's kills, and the exit codes of the jobs it waited
	// out, were refused at the provider's seal. The supervisor seals this one itself, once
	// bg.stopAll has joined every background emitter and before the drain that precedes the
	// terminal acknowledgement, so that drain still sends a buffer nothing can append to.
	bgEmissionGate := &eventEmissionGate{}
	flushGate := newEventFlushGate()
	criticalFlushFence := &criticalEventFlushFence{}
	if linkStream != nil {
		// A CURRENT_WORK acknowledgement the link's ingest refuses fails this session's flushes.
		linkStream.setFence(criticalFlushFence)
	}
	// A reply that links a file by the path it wrote it to (an agent's own mock, most of the time)
	// gets that file uploaded here, before the batch is posted — see reply_attachments.go for why
	// this belongs to the flush and not to the engine's reader. The roots are this session's own
	// directories; the memo keeps a retried batch, or a mock linked twice, from being uploaded
	// again under a second id.
	replyFiles := replyFilesOf(sessionID)
	defer replyFileMemos.Delete(sessionID)
	replyFileRoots := []string{execDir, uploadsDir(sessionID)}
	// takeBuffered takes what is buffered, its reply files uploaded.
	takeBuffered := func(flushCtx context.Context) []RunEvent {
		taken := eventBuf.take()
		if len(taken) == 0 {
			return nil
		}
		// This runs under the flush permit, so a slow upload holds back the events after it. Each
		// file is still given its own time (replyAttachmentUploadTimeout): a reply whose pictures
		// arrive late beats one whose pictures never arrive.
		attachLocalReplyFiles(flushCtx, t, sessionID, taken, replyFileRoots, replyFiles)
		return taken
	}
	// flushWithoutLink posts what is buffered on a transport with no link, which no daemon has: the session
	// loops' unit tests run on one, against a control plane of their own. It goes as requests of at most
	// maxEventBatchBytes, one at a time and in seq order, so the control plane only ever holds a prefix of
	// what was taken: the seq a reclaim resumes after (MaxSeq) still marks where the unsent rest begins.
	flushWithoutLink := func(flushCtx context.Context) error {
		if err := criticalFlushFence.check(); err != nil {
			return err
		}
		events := takeBuffered(flushCtx)
		for len(events) > 0 {
			batch := events[:eventBatchLen(events, maxEventBatchBytes)]
			serverRejections := 0
			err := retryIdempotentWhile(flushCtx, func(attemptCtx context.Context) error {
				return t.postEvents(attemptCtx, sessionID, RunEventBatch{Events: batch})
			}, eventFlushRetryPolicy(&serverRejections))
			if err != nil && serverRejections >= maxEventFlushServerRejections {
				logln("dropping", len(batch), "events for", sessionID,
					fmt.Sprintf("(seq %d-%d)", batch[0].Seq, batch[len(batch)-1].Seq),
					"after", serverRejections, "server rejections:", err)
				backlog.settled(len(batch))
				err = criticalFlushFence.recordDropped(batch, err)
				events = events[len(batch):]
			} else if err == nil {
				backlog.settled(len(batch))
				events = events[len(batch):]
				continue
			}
			if isLeaseOwnershipError(err) {
				// Another process owns the session now: none of this will ever be sent from here.
				backlog.settled(len(events))
				markOwnershipLost(err)
				return err
			}
			// Keep what is still unsent available to the final flush. Requests are seq-idempotent, so
			// restoring after a lost committed response is safe and avoids dropping the tail.
			eventBuf.restore(events)
			return err
		}
		return nil
	}
	// submitToLink hands what is buffered to the session's event stream, which holds it until the
	// control plane has stored it (link_events.go).
	submitToLink := func(flushCtx context.Context) error {
		if err := criticalFlushFence.check(); err != nil {
			return err
		}
		taken := takeBuffered(flushCtx)
		err := linkStream.submit(taken)
		backlog.settled(len(taken)) // the stream counts what it holds
		if err == nil {
			// Given up since the last flush, with nothing new to hand over: the session ends all the same.
			err = linkStream.givenUp()
		}
		if isLeaseOwnershipError(err) {
			markOwnershipLost(err)
		} else if errors.Is(err, errLinkEventsAbandoned) {
			markEventsGivenUp(err)
		}
		return err
	}
	// flushEvents hands what is buffered to the session's event stream. wait has it return only once all of it
	// is stored, which every flush but the periodic one asks for. The periodic flush only hands events over, and
	// the stream sends them at its own pace, so the buffer never grows while the link waits for anything.
	flushEvents := func(ctx context.Context, wait bool) error {
		if linkStream == nil {
			return flushGate.run(ctx, flushWithoutLink)
		}
		if err := flushGate.run(ctx, submitToLink); err != nil || !wait {
			return err
		}
		err := linkStream.waitStored(ctx)
		if isLeaseOwnershipError(err) {
			markOwnershipLost(err)
		} else if errors.Is(err, errLinkEventsAbandoned) {
			markEventsGivenUp(err)
		}
		if err == nil {
			err = criticalFlushFence.check()
		}
		return err
	}
	flushWithContext := func(ctx context.Context) error { return flushEvents(ctx, true) }
	periodicEventCtx, cancelPeriodicEvents := context.WithCancel(eventCtx)
	flushPeriodic := func() {
		if err := flushEvents(periodicEventCtx, false); err != nil && periodicEventCtx.Err() == nil && !isLeaseOwnershipError(err) &&
			!errors.Is(err, errLinkEventsAbandoned) {
			logln("event flush failed for", sessionID+":", err)
		}
	}
	// The reason a run failed is emitted as an error event and, until now, went no
	// further: a session that died in the auth preflight showed FAILED with
	// `error: null` on its record, so the CLI and UI reported an unexplained
	// failure for something as actionable as "signed out". Measured on this
	// runner: 101 sessions failed that way and all 101 had a null error while
	// run_event held the message. Keep the last one so finalize can carry it.
	var lastErrMu sync.Mutex
	lastErrorMessage := ""
	// The code the last ERROR was decided with (failure_code.go), "" when it named none: finalize sends it beside the
	// message. Under lastErrMu.
	lastFailureCode := ""
	// The failure kind the last ERROR was decided with (failureKindKey), "" when it named none. Under lastErrMu.
	lastErrorKind := ""
	// What the run's last FAILED turn failed with, as its adapter classified it, its admission (§5.1) and whether
	// nothing ran: finalize carries them on a FAILED end, which is all the control plane has when the turn's own
	// report was never accepted. Under lastErrMu.
	var lastTurnFailure *RunFailure
	var lastTurnAdmission, lastTurnNothingRan *bool
	// Whether the engine produced anything (a reply, thinking, a tool call or its result) since the last turn ended:
	// what a run that ends on a failed start reports as its admission (runStartAdmission). Under lastErrMu.
	producedSinceTurnEnd := false
	// Whether a message was handed to an engine, or one produced anything, since the last turn ended
	// (runStartNothingRan). Under lastErrMu.
	handedSinceTurnEnd := false
	// noteLinkFailed records the code of a run that ends because the control plane refused its inbox generation. Such a
	// run sends no message, so one that has an error to say ends on that instead, and keeps its code or its lack of one.
	noteLinkFailed := func() {
		lastErrMu.Lock()
		if lastErrorMessage == "" {
			lastFailureCode = failureCodeRunnerLinkFailed
		}
		lastErrMu.Unlock()
	}
	// Baseline for the main-checkout card below, taken before this session runs anything so
	// pre-existing changes are never blamed on it. Nil unless the session is isolated.
	mainCheckout := watchMainCheckout(job.WT)
	// The session's background work (newBgTailer below), declared ahead of emitThrough, which
	// announces its runner-hosted jobs again behind every `resumed` handshake.
	var bg *bgTailer
	// What this run's events say is executing, for the heartbeat to state whole (session_executing.go).
	executing := newExecutingFold()
	// Declared ahead of emitThrough, which spawns it behind a successful turn_end, and assigned
	// once emitFor exists: the server's next-message guess for an engine without one
	// (orbit_prompt_suggestion.go), filed against the turn it follows like the engine's own.
	var requestOrbitSuggestion func(turnID string, at int)
	// emitOne buffers one event, filed against turnID, if gate still admits it (emitThrough).
	emitOne := func(gate *eventEmissionGate, turnID, eventType string, payload map[string]interface{}) {
		// Every owner-request secret this runner holds is scrubbed from every string of the payload before anything
		// below reads it, the spool included (secret_store.go).
		payload = runnerSecrets().scrubPayload(payload)
		// The one place a turn the engine runs on its own shows up at all. Told before the
		// event is buffered, so nothing reading the stream is ahead of the pool.
		if pool.engineTurnEvent(live, eventType, payload) && t.returnHeldSlot != nil {
			go t.returnHeldSlot(sessionID) // the engine's own turn ended under a claim held for the update
		}
		executing.observe(eventType, payload)
		// A tool may have written to the volume (a commit, an edit): a managed runner syncs it
		// behind the tool, in the background, without holding the stream up (volume_durability.go).
		if eventType == evToolResult {
			volumeSyncAfterTools.nudge()
		}
		// A delegate call, whose id an engine other than Claude Code does not send with it (delegateCallLog).
		delegateCalls.note(sessionID, eventType, payload)
		if eventType == evError {
			if msg, ok := payload["message"].(string); ok && strings.TrimSpace(msg) != "" {
				code, _ := payload[failureCodeKey].(string)
				kind, _ := payload[failureKindKey].(string)
				lastErrMu.Lock()
				lastErrorMessage, lastFailureCode, lastErrorKind = msg, code, kind
				lastErrMu.Unlock()
			}
		}
		if engineProduced(eventType) || eventType == evTurnEnd {
			lastErrMu.Lock()
			producedSinceTurnEnd = eventType != evTurnEnd
			lastErrMu.Unlock()
		}
		if engineProduced(eventType) || eventType == evUser || eventType == evUserDelivery || eventType == evTurnEnd {
			lastErrMu.Lock()
			handedSinceTurnEnd = eventType != evTurnEnd
			lastErrMu.Unlock()
		}
		admitted := gate.run(func() {
			var ended map[string]interface{}
			at := eventBuf.add(turnID, eventType, payload, func(ev RunEvent) {
				backlog.buffered()
				if coordinatorContextBoundaryEvent(ev.Type, ev.Payload) {
					coordinatorContextBarrier.mark()
				}
				if ev.Type == evTurnEnd {
					ended = ev.Payload
				}
			})
			// Only a turn that ran to an answer earns a guess at what follows it, and only a
			// turn the person opened: claude's own side turns arrive with no turnID at all.
			if wantsOrbitSuggestions && ended != nil && turnID != "" && turnEndSucceeded(ended) {
				go requestOrbitSuggestion(turnID, at)
			}
		})
		// A `resumed` handshake says this session's engine was replaced, and the control plane empties
		// the session's running background set on it (runner-api.controller bgReset): the replaced
		// engine's own shells died with it. The jobs this runner hosts did not, so each one still
		// running is announced again, behind the handshake that erased it. Every in-place restart says
		// so through here, the supervisor's own and those inside a provider's loop alike.
		if admitted && eventType == evSystem {
			if subtype, _ := payload["subtype"].(string); subtype == "resumed" {
				bg.announceRunningJobs()
				// The SubAgents this runner hosts did not die with the engine either (subagent.go).
				bg.mu.Lock()
				announceSubagents := bg.announceSubagents
				bg.mu.Unlock()
				if announceSubagents != nil {
					announceSubagents()
				}
			}
		}
		// What the parent's own edit tools write, for a stopped SubAgent's hold to leave to it (subagent_tree.go).
		if admitted && bg != nil {
			bg.parentEdits.note(eventType, payload)
		}
		// Do NOT postEvents inline: emit runs on the stdout-reader goroutine, and a
		// slow post must never stall draining claude's stdout (backpressure freeze).
		// The 250ms flush goroutine owns all network sends.
	}
	// The tool calls each turn has open, so a runner stop that cuts the turn answers them in the
	// transcript before its interrupt (interrupted_tool_calls.go): every engine's events pass here.
	toolCalls := &interruptedToolCalls{}
	// How the turn used Orbit, in counts and codes only, filed ahead of its turn_end (agent_contract_telemetry.go).
	contractTelemetry := newSessionAgentContractTelemetry(job)
	// emitThrough buffers one event, filed against turnID, if gate still admits it — preceded, for a
	// runner stop's interrupt, by the synthetic results of the calls that turn leaves open, and for a
	// turn_end by the turn's agent-contract telemetry.
	emitThrough := func(gate *eventEmissionGate, turnID, eventType string, payload map[string]interface{}) {
		for _, result := range toolCalls.observe(turnID, eventType, payload) {
			emitOne(gate, turnID, evToolResult, result)
		}
		if summary := contractTelemetry.observe(turnID, eventType, payload); summary != nil {
			emitOne(gate, turnID, evSystem, summary)
		}
		if start := streamStart.observe(eventType, payload); start != nil {
			emitOne(gate, turnID, evSystem, start)
		}
		emitOne(gate, turnID, eventType, payload)
	}
	// emitFor files one event against a turn the caller names, instead of against whatever
	// the attribution cursor happens to hold. Only one thing needs it: a steer's own `user`
	// event belongs to the steer's turn, while every byte the engine is streaming at that
	// moment still belongs to the turn being steered. Moving the cursor to emit it and
	// moving it back would file whatever the stdout reader emitted in between under the
	// wrong turn — which is the crossing this avoids rather than races.
	emitFor := func(turnID, eventType string, payload map[string]interface{}) {
		emitThrough(emissionGate, turnID, eventType, payload)
	}
	// The server's guess rides eventCtx like every other post-turn send, and is dropped the
	// moment the session has moved on: any event buffered after this turn's end (a new message
	// has answered what the guess was predicting) or a turn already running makes it stale.
	requestOrbitSuggestion = func(turnID string, at int) {
		fetchOrbitSuggestion(eventCtx, t, sessionID, turnID, func() bool {
			moved := eventBuf.at() != at
			curTurnMu.Lock()
			busy := curTurn != ""
			curTurnMu.Unlock()
			return moved || busy
		}, func(text string) {
			emitFor(turnID, evPromptSuggestion, map[string]interface{}{"text": text, "source": "orbit"})
		})
	}
	// The ordinary path: whatever turn the session is attributing to right now, through gate.
	emitOn := func(gate *eventEmissionGate) emitFn {
		return func(eventType string, payload map[string]interface{}) {
			curTurnMu.Lock()
			tid := curTurn
			curTurnMu.Unlock()
			emitThrough(gate, tid, eventType, payload)
		}
	}
	emit := emitOn(emissionGate)
	// Where a file left out of a commit for holding a secret is told about (secretUnstagedWarning).
	defer registerSecretWarnings(sessionID, emit, func() string {
		curTurnMu.Lock()
		defer curTurnMu.Unlock()
		return curTurn
	})()
	// Where a main checkout result line the control plane queued as a `notice` turn is written (main_checkout_notice.go).
	defer registerMainCheckoutNotices(sessionID, emitFor)()

	// What the stream still holds, left in the spool by an earlier process or not yet seen stored for an
	// earlier supervisor of the session, is stored before this supervisor emits anything: it was written
	// first, so it is stored first, and nothing numbered after it lands ahead of it. The wait ends with the session, its lease or the runner's stop; what is still held
	// then goes ahead of everything else in every flush after it, and back to the spool if the runner stops.
	if linkStream != nil {
		if held, through := linkStream.holding(); held > 0 {
			spoolCtx, cancelSpool := contextUntilEither(sessionCtx, shutdownCtx)
			err := flushWithContext(spoolCtx)
			cancelSpool()
			if err != nil {
				logln(fmt.Sprintf("runner link: of the %d events session %s held through seq %d, not all are stored yet (%v); every flush sends them first",
					held, sessionID, through, err))
			} else {
				logln(fmt.Sprintf("runner link: the %d events session %s held through seq %d are stored; its new events are numbered from seq %d",
					held, sessionID, through, seq))
			}
		}
	}

	if job.FreshBaseNotice != "" {
		emit(evSystem, map[string]interface{}{"notice": job.FreshBaseNotice})
	}
	// Before any engine fetches the first turn, so the control plane can hand the run the warning with it.
	runAcceptancePreflight(sessionCtx, t, job, execDir, emit)

	// Snappier streaming for interactive: flush every 250ms (vs 1s one-shot).
	stopFlush := make(chan struct{})
	var flushWg sync.WaitGroup
	flushWg.Add(1)
	go func() {
		defer flushWg.Done()
		tk := time.NewTicker(250 * time.Millisecond)
		defer tk.Stop()
		for {
			select {
			case <-stopFlush:
				return
			case <-tk.C:
				flushPeriodic()
			case <-eventBuf.soon: // a boundary event over the link
				flushPeriodic()
			}
		}
	}()
	var stopFlushOnce sync.Once
	stopEventFlusher := func() {
		stopFlushOnce.Do(func() {
			close(stopFlush)
			// Interrupt a periodic retry before waiting for its goroutine. Its
			// batch is restored to the buffer, then the caller performs one final
			// send with its own terminal/shutdown context.
			cancelPeriodicEvents()
			flushWg.Wait()
		})
	}
	defer stopEventFlusher()

	// Watches background-shell output files for live output and turns Claude's
	// <task-notification> messages into durable completion events. Shared across respawns;
	// all tails stop when this session run returns.
	// The pool is told about every shell tailed here: a background shell writes
	// this session's checkout for as long as it runs, and a merge/commit/GC that
	// only looked at the turn permit would rewrite the checkout under it.
	bg = newBgTailer(sessionCtx, emitOn(bgEmissionGate), pool.worktreeHoldsFor(job.SessionID))
	defer bg.stopAll()
	bg.parentEdits.mu.Lock()
	bg.parentEdits.dir = execDir
	bg.parentEdits.mu.Unlock()
	// A session another runner process took over ends here without being ended: its SubAgents are stopped owing
	// the parent a wake, which the server delivers in the session's new home (subagent.go).
	bg.subagentHandoff = func() bool { return ownershipLost.Load() && ctx.Err() == nil }
	// A coordinator handing over ends here leaving its SubAgents and jobs running (session_keep_work.go). What an
	// earlier run of this session was told is not this run's: it is cleared as this one starts.
	clearSessionKeepsWork(sessionID)
	bg.endKeepsWork = func() bool { return sessionKeepsWork(sessionID) }
	// A Monitor watches from inside this engine, so the pool's warm timer and LRU order are what
	// end it — between turns, where the agent is not there to see the events stop coming, and
	// where Claude writes no terminal notification for it. Lend the pool the one fact that defers
	// both, up to the pool's own ceiling. Lock-free on the tailer's side on purpose: the pool
	// holds p.mu when it asks, and this tailer reaches into the pool from under b.mu.
	clearMonitorProbe := pool.setMonitorProbe(live, bg.hasLiveMonitors)
	defer clearMonitorProbe()
	// A SubAgent of the session still running defers the idle park the same way, until it ends (subagent.go).
	clearSubagentProbe := pool.setSubagentProbe(live, bg.hasRunningSubagents)
	defer clearSubagentProbe()
	// A runner that stops — re-executing into an update, or its service stopped — ends these
	// jobs too, and that is not this session ending. Its drain starts the moment the runner
	// starts to stop rather than after this supervisor's turn drain, so what it kills is
	// reported inside the grace the final event flush is given (eventCtx above).
	bg.drainOnRunnerShutdown(shutdownCtx)
	// A job that asked to wake this session does it through the control plane, which files the wake
	// as a turn: delivered to the resident engine, or resumed into a new one when the engine that
	// started the wait is gone. The receipt says which, for this runner's log.
	bg.wakeSessionVia(func(wake bgWake) error {
		receipt, err := t.backgroundWake(job.SessionID, wake)
		if err == nil {
			logln(fmt.Sprintf("⏰ background %s %s asked to wake session %s (%s): %s %s",
				wake.Kind, wake.JobID, job.SessionID, wake.Trigger, receipt.Outcome, receipt.TurnID))
		}
		return err
	})
	// A runner re-executing into a self-update hands this session's jobs on to its next image instead
	// of ending them (handOffJobs). Should that image never come, they are ended after this supervisor
	// has returned, and reported through its event stream all the same — past the gates, which closed
	// with it. Jobs the runner adopted for this session across such a re-exec are this supervisor's now.
	// A bg_run {sandbox} job's kill calls the sandbox with the runner's credential, for this session (§7.3).
	bg.sandboxCallsVia(t, job.SessionID)
	bg.recordJobs(sessionID, pool, func(payload map[string]interface{}) error {
		emitThrough(&eventEmissionGate{}, "", evBackgroundTask, payload)
		reportCtx, cancelReport := context.WithTimeout(context.Background(), bgHandedOnReportTimeout)
		defer cancelReport()
		return flushWithContext(reportCtx)
	})
	if adopted := pool.takeHostlessJobs(sessionID); len(adopted) > 0 {
		bg.adoptJobs(adopted)
		// Announced before this session's first inbox fetch: the control plane writes the turn it hands
		// out with a <background-jobs> note, and a job last reported by the image before reads there as
		// one whose runner went away, ended. The Update Now drill (2026-11-12) caught a Claude session
		// told its adopted ticker had ended while the same jobs on a Codex session read as running.
		flushCtx, cancelFlush := context.WithTimeout(context.Background(), bgHandedOnReportTimeout)
		if err := flushWithContext(flushCtx); err != nil {
			logln("could not report the background jobs adopted for", sessionID, "before its first turn:", err)
		}
		cancelFlush()
	}
	// From here on this run states, on every heartbeat, what is executing in the session: its jobs adopted above included.
	clearExecutingProbe := pool.setExecutingProbe(live, executingProbeFor(executing, bg))
	defer clearExecutingProbe()
	// Claude records background-shell completions in its transcript even while the session is
	// idle, but only streams them to stdout on the next turn; tail the transcript so a shell
	// that finishes between turns still clears from the "Background processes" tray. (Claude
	// only — Codex has no such transcript; the glob would simply never match.)
	// Watched again for each claim a cold supervisor adopts (below), whose env may name another account.
	watchClaudeTranscript := func(job *ClaimedSession) {
		if runtimeProvider(job) != providerClaude {
			return
		}
		// The account's own config directory when dispatch named one: the transcript is written
		// wherever that session's CLI keeps its state, not necessarily in the runner's own.
		configDir, err := claudeSessionAccountDir(job.Agent.Env, execDir)
		if err != nil {
			logln("claude transcript watcher: cannot resolve the config dir:", err)
			configDir = ""
		}
		bg.startTranscriptWatcher(job.SessionUUID, configDir)
	}
	watchClaudeTranscript(job)
	// The door the agent's background jobs come in through, served for the life of
	// this session run rather than of any one engine: a job outlives the engine
	// that asked for it, and the agent finds it again by the same id after a
	// respawn.
	//
	// Every provider, not just Claude. The bg_* tools are advertised by the `orbit`
	// MCP server, which all four engines are configured with, so gating the service
	// on one engine did not hide the tools from the others — it only guaranteed
	// they were refused. What stays Claude-only is the *guard* that pushes an agent
	// here (claude_spawn.go); each engine's own background mechanism, and what
	// Orbit can do about it, is recorded beside that engine's spawn.
	if stopBgJobService, err := startSessionBgJobService(sessionCtx, t, bg, job, execDir, scratch, pool); err != nil {
		// Not fatal, and not silent: the bg_* tools report the transport as
		// unavailable, and the agent keeps the engine-owned shells it has today.
		logln("background job service unavailable for", sessionID+":", err)
	} else {
		defer func() {
			// The session ended, rather than this runner stopping or the session moving to another process:
			// an `orbit secret exec` still running is told so (endSessionLeases).
			if shutdownCtx.Err() == nil && ownershipCtx.Err() == nil {
				endSessionLeases(sessionID)
			}
			stopBgJobService()
			delegateCalls.forget(sessionID)
		}()
	}

	logln(fmt.Sprintf("> interactive run %s — %s", job.SessionID, job.Title))
	status := stCancelled
	// What a FAILED finalize names its failure as, when it is one the control plane treats apart: a
	// run refused or stopped for the region (sessionProcessRegionRefused, sessionProcessRegionStopped).
	finalizeSubtype := ""
	turnAckCtx, cancelTurnAcks := turnAckContext(ownershipCtx, sessionCtx, shutdownCtx)
	defer cancelTurnAcks()
	var pendingTerminalAck terminalTurnAckHandoff
	type engineStopHandle struct{ cancel context.CancelFunc }
	var engineStopMu sync.Mutex
	var currentEngine *engineStopHandle
	stopCurrentEngine := func() bool {
		engineStopMu.Lock()
		handle := currentEngine
		engineStopMu.Unlock()
		if handle == nil || handle.cancel == nil {
			return false
		}
		handle.cancel()
		return true
	}
	// unansweredAtStop is why a completion stays for the runner's next process: err, when the runner
	// stopped before the control plane answered it (turn_complete_journal.go).
	unansweredAtStop := func(err error) error {
		return completionUnansweredAtStop(err, shutdownCtx.Err() != nil, criticalFlushFence.check() != nil)
	}
	// A turn ack is the active-permit handoff point. The server keeps RUNNING when
	// a queued follow-up is immediately ready; every other authoritative status
	// releases this generation's permit (AWAITING_INPUT also starts the warm TTL).
	completeTurn := func(req TurnCompleteRequest, providerContexts ...context.Context) error {
		streamStart.reset()
		// An acceptance command the runner's own stop killed (an update's drain, a shutdown) has no verdict to
		// deliver. Leave it in flight without sending or journaling it. The next process runs it again.
		if req.AcceptanceCutShort && shutdownCtx.Err() != nil {
			logln(fmt.Sprintf("acceptance command of turn %s of session %s was cut short by the runner's stop: no completion is sent or kept, and the runner's next process runs it again",
				req.TurnID, sessionID))
			return nil
		}
		// Every owner-request secret's value out of its text and patches, before it is kept on disk or sent
		// (secret_wire.go).
		req = scrubTurnComplete(req, sessionID)
		// A classification and an admission belong to a FAILED turn only (engine_failure.go); the last one is the
		// run's, for finalize.
		if req.Status != stFailed {
			req.Failure, req.Admission, req.NothingRan, req.FailureCode = nil, nil, nil, ""
		} else {
			lastErrMu.Lock()
			lastTurnFailure, lastTurnAdmission, lastTurnNothingRan = req.Failure, req.Admission, req.NothingRan
			lastErrMu.Unlock()
		}
		// Every engine's completion of a turn in a worktree passes here, so this is where it names the default target.
		if req.IsolationStatus != "" {
			req.DefaultMergeTarget = defaultMergeTargetForWT(job.WT)
		}
		// Kept before anything else: the flush below sends no completion when it fails, and a runner that
		// stops, or is killed, before the control plane answers leaves it to its next process.
		completions.keep(req)
		// Say it while the author is still here. Emitted before anything terminal below: a failed
		// turn seals event admission on its way out, and events posted after the session goes
		// terminal are persisted but no longer broadcast — the notice would exist and nobody
		// would see it. Every runtime's turn ends through this one function, so this covers all
		// of them; non-isolated sessions have no watch and skip it entirely.
		if notice := mainCheckout.changed(); notice != nil {
			emit(evSystem, notice.payload())
		}
		completionCtx := turnAckCtx
		cancelCompletion := func() {}
		// A failed turn ends the Session (see /turn-complete), task-bound or not: the
		// control plane cannot show a failure it parked as AWAITING_INPUT. Both kinds take
		// the terminal handoff below, whose ordering — drain the events, THEN terminalize —
		// is what keeps the error itself on screen: events posted after the Session is
		// terminal are persisted but no longer broadcast, so a watching client would see the
		// status flip to Failed with no sign of what failed until it reloaded.
		failedTurn := turnCompletionEndsSession(req)
		var providerCtx context.Context
		// A provider's asynchronous finalizer must not keep its generation alive
		// after cleanup begins.
		if len(providerContexts) > 0 && providerContexts[0] != nil {
			providerCtx = providerContexts[0]
			completionCtx, cancelCompletion = contextUntilEither(turnAckCtx, providerCtx)
		}
		defer cancelCompletion()
		// A failed turn terminalizes the Session in /turn-complete. Its provider stage only
		// seals admission and attempts a bounded early flush; the supervisor performs the
		// reliable drain and terminal acknowledgement after all emitters join.
		if failedTurn {
			// Close event admission before asking the provider generation to exit. A
			// bounded early flush reduces latency; the supervisor performs the stable,
			// session-scoped drain after every provider/background emitter has joined.
			emissionGate.seal()
			stopEventFlusher()
			flushCtx, cancelFlush := context.WithTimeout(completionCtx, terminalEventFlushTimeout)
			flushErr := flushWithContext(flushCtx)
			cancelFlush()
			if isLeaseOwnershipError(flushErr) {
				markOwnershipLost(flushErr)
				stopCurrentEngine()
				completions.settle(req.TurnID, nil) // the session is another process's now
				return flushErr
			}
			if flushErr != nil {
				logln("pre-terminal event flush failed for", sessionID+":", flushErr)
			}
			permitGeneration := pool.permitGeneration(live)
			if permitGeneration == 0 || !pendingTerminalAck.store(req, permitGeneration) {
				stopCurrentEngine()
				err := fmt.Errorf("failed-turn completion lost its exact local permit")
				completions.settle(req.TurnID, unansweredAtStop(err))
				return err
			}
			if !stopCurrentEngine() {
				pendingTerminalAck.clear(req.TurnID)
				err := fmt.Errorf("failed-turn completion has no provider generation to stop")
				completions.settle(req.TurnID, unansweredAtStop(err))
				return err
			}
			// Kept until the supervisor's terminal acknowledgement below is answered.
			logln("failed-turn completion handed to session supervisor for", sessionID)
			return nil
		}
		// Every completion first flushes runtime delivery acknowledgements. The same barrier also
		// drains every sparse-coordinator compaction generation, so neither a CURRENT_WORK receipt
		// nor the context boundary it rode can remain behind the completion that decides its fate.
		var permitGeneration uint64
		next, err := coordinatorContextBarrier.beforeTurnComplete(
			completionCtx,
			flushWithContext,
			func(turnCompleteCtx context.Context) (string, error) {
				// Capture before the network round-trip. Once the server commits
				// AWAITING_INPUT, a new send/claim may reach pool.activate before this
				// response returns; generation matching prevents this old ack from
				// releasing the new claim's permit.
				permitGeneration = pool.beginTurnCompletion(live)
				// What the turn wrote — the engine's transcript, its Git work — is on the volume
				// before the control plane hears the turn is over.
				syncManagedVolume("a turn", execDir)
				// After the flush above, which attached the reply's files and knows the links it left, and before
				// the completion, which keeps the session running when it finds the turn this queues.
				requestReplyFileSelfFix(replyFiles, job, req, shutdownCtx.Err() != nil, func(turnID, message string) (replyFileWakeReceipt, error) {
					return t.replyFileWake(sessionID, turnID, message)
				})
				// Agent-First Landing (§6.4, §9.2): POLICY_GATE and LANDING_VERIFIER runs must leave
				// their CANDIDATE_COMMIT worktree untouched (git status --porcelain clean and HEAD == candidateCommitSha).
				if req.Status != stCancelled {
					enforceCandidatePostTurnClean(job, &req)
				}
				return t.turnComplete(turnCompleteCtx, sessionID, req)
			},
		)
		completions.settle(req.TurnID, unansweredAtStop(err))
		if isLeaseOwnershipError(err) {
			markOwnershipLost(err)
		}
		if err == nil && terminalTurnCompleteStatus(next) {
			stopCurrentEngine()
		} else if err == nil && !retainsTurnPermit(next) {
			pool.park(live, permitGeneration)
		} else if err == nil {
			// The permit went straight to a queued follow-up; a drain for an update holds it back.
			pool.holdFollowUpForUpdate(live, permitGeneration)
		}
		pool.endTurnCompletion(live)
		// The browser lease lasts the holder's turn (browser_supervisor.go).
		runnerBrowser().Release(sessionID)
		return err
	}
	// The server changes PENDING -> RUNNING before returning a claim and may wake
	// this warm process's inbox before the claim HTTP response reaches runLoop.
	// Gate executable turns locally until pool.activate has installed that permit;
	// control turns deliberately bypass this hook in the provider loops.
	waitTurnPermit := func(waitCtx context.Context) bool {
		return pool.waitActive(live, waitCtx, shutdownCtx)
	}
	firstSpawn := firstSpawnFor(job)
	lastClaimJob := job
	respawns := 0
	terminalAckSettled := false
	// failedTurnHeld: a failed turn this run reported under the session-release protocol holds the session for this
	// run's release, or may (session_release.go failedTurnHold). The run ends then by the release alone, with the
	// failure's permanent commit; nothing else this supervisor does takes another turn.
	failedTurnHeld := false
	hold := holdNone
	leaseResetGeneration := ""
	retirePendingGeneration := func() error {
		if leaseResetGeneration == "" {
			return nil
		}
		generation := leaseResetGeneration
		releaseCtx, releaseCancel := context.WithTimeout(context.Background(), finalLeaseReleaseTimeout)
		err := retryReleaseTurnLeases(releaseCtx, func(attemptCtx context.Context) error {
			return t.releaseTurnLeases(attemptCtx, sessionID, generation)
		})
		releaseCancel()
		if err == nil && leaseResetGeneration == generation {
			leaseResetGeneration = ""
		}
		return err
	}
	// retireStoppedGeneration retires the generation of an engine that has stopped, and waits out a control plane that
	// cannot be reached: the network gone, an apiserver deploy, a database failing over, the runner link down. A release
	// that fails that way (isRetryableTransportError) is sent again, with retryReleaseTurnLeases' capped backoff, until it
	// lands, the session is cancelled or the runner stops. The supervisor does nothing else meanwhile: it takes no turn
	// and activates no generation, and the session keeps the state it had. A refusal, another process owning the session
	// among them, is returned at once, as it always was.
	retireStoppedGeneration := func() error {
		began := time.Now()
		err := retirePendingGeneration()
		if err == nil || !isRetryableTransportError(err) || sessionCtx.Err() != nil || shutdownCtx.Err() != nil {
			return err
		}
		generation := leaseResetGeneration
		logln(fmt.Sprintf("inbox generation of %s not released yet (%v): the control plane cannot be reached, so the release goes again until it lands, and the session takes no turn until then",
			sessionID, err))
		retryCtx, cancelRetry := contextUntilEither(sessionCtx, shutdownCtx)
		defer cancelRetry()
		err = retryReleaseTurnLeases(retryCtx, func(attemptCtx context.Context) error {
			return t.releaseTurnLeases(attemptCtx, sessionID, generation)
		})
		if err != nil {
			return err
		}
		if leaseResetGeneration == generation {
			leaseResetGeneration = ""
		}
		logln(fmt.Sprintf("inbox generation of %s released %s after its engine stopped", sessionID, time.Since(began).Round(time.Millisecond)))
		return nil
	}
	// The completions an earlier process kept of this session's turns, because it stopped before the control plane
	// answered them (turn_complete_journal.go), go now: after the events the spool held, stored above, and before this
	// supervisor's first inbox fetch, so that no fetch hands a turn whose engine finished it to an engine again. Each is
	// answered as completeTurn's own: AWAITING_INPUT parks, RUNNING keeps the permit for the follow-up queued behind it,
	// and a terminal status ends the run, as a failed turn's acknowledgement does.
	for _, kept := range completions.pending() {
		if sessionCtx.Err() != nil || shutdownCtx.Err() != nil {
			break
		}
		permitGeneration := pool.permitGeneration(live)
		next, declared, err := t.turnCompleteReporting(turnAckCtx, sessionID, kept)
		completions.settle(kept.TurnID, unansweredAtStop(err))
		if err != nil {
			switch {
			case isLeaseOwnershipError(err):
				completions.log(fmt.Sprintf("runner link: the completion an earlier process kept of turn %s of session %s is dropped: the control plane refused it for the session (%v)",
					kept.TurnID, sessionID, err))
				markOwnershipLost(err)
			case shutdownCtx.Err() == nil:
				completions.log(fmt.Sprintf("runner link: the completion an earlier process kept of turn %s of session %s is dropped: the control plane refused it (%v); the turn is handed out again, as it was before completions were kept",
					kept.TurnID, sessionID, err))
			}
			break
		}
		completions.log(fmt.Sprintf("runner link: turn %s of session %s, which an earlier process finished, is settled from the completion it kept: %s",
			kept.TurnID, sessionID, next))
		if terminalTurnCompleteStatus(next) {
			terminalAckSettled = true
			status = next
			leaseResetGeneration = ""
			break
		}
		if heldByFailedTurn(declared, next) {
			failedTurnHeld, hold = true, holdConfirmed
			status = stFailed
			break
		}
		if !retainsTurnPermit(next) {
			pool.park(live, permitGeneration)
		}
	}
	for !terminalAckSettled && !failedTurnHeld {
		if sessionCtx.Err() != nil || shutdownCtx.Err() != nil {
			break
		}
		if !pool.waitActive(live, sessionCtx, shutdownCtx) {
			break
		}
		leaseGeneration, generationErr := newLeaseGeneration()
		if generationErr != nil {
			logln("failed to create inbox lease generation for", sessionID+":", generationErr)
			break
		}
		engineGeneration, claimedJob, ok := pool.reserveEngine(live, sessionCtx, shutdownCtx)
		if !ok {
			continue
		}
		// A cold supervisor receives a fresh claim payload before it starts. Adopt
		// its current model/env/runtime ids while retaining the runner-local WT that
		// sessionPool.activate copied over. The job service and the transcript watcher
		// started from the reclaim row, whose env a server may withhold (configOnClaim):
		// they follow the claim too.
		if claimedJob != nil && claimedJob != lastClaimJob {
			job = claimedJob
			lastClaimJob = claimedJob
			firstSpawn = firstSpawnFor(job)
			noteConversationRanElsewhere(job)
			writeSessionMeta(scratch, job, execDir)
			engineProvider.Store(runtimeProvider(job))
			adoptSessionClaim(job)
			watchClaudeTranscript(job)
		}
		// From the first activation attempt onward the server may have committed this
		// generation even if its response never reaches us. Keep a release backstop before
		// issuing the request so cancellation cannot strand an active fence.
		leaseResetGeneration = leaseGeneration
		activateBaseCtx, activateBaseCancel := contextUntilEither(sessionCtx, shutdownCtx)
		activateCtx, activateCancel := context.WithTimeout(activateBaseCtx, leaseActivationTimeout)
		var activated ActivateTurnLeasesResponse
		activateErr := retryActivateTurnLeases(activateCtx, func(attemptCtx context.Context) error {
			var err error
			activated, err = t.activateTurnLeases(attemptCtx, sessionID, leaseGeneration)
			return err
		})
		activateCancel()
		activateBaseCancel()
		if activateErr != nil {
			pool.engineStopped(live, engineGeneration)
			releaseErr := retirePendingGeneration()
			if releaseErr != nil {
				logln("inbox generation cleanup after activation failed for", sessionID+":", releaseErr)
			}
			if isLeaseOwnershipError(activateErr) {
				markOwnershipLost(activateErr)
			} else if isLeaseOwnershipError(releaseErr) {
				markOwnershipLost(releaseErr)
			} else if isRetryableTransportError(activateErr) && sessionCtx.Err() == nil && shutdownCtx.Err() == nil {
				// Bound each activation/release attempt so no resident engine is held while
				// the control plane is unavailable. Keep reconciling this already-RUNNING
				// turn without finalizing or forgetting its local supervisor.
				for releaseErr != nil && isRetryableTransportError(releaseErr) && sessionCtx.Err() == nil && shutdownCtx.Err() == nil {
					select {
					case <-sessionCtx.Done():
					case <-shutdownCtx.Done():
					case <-time.After(time.Second):
					}
					if sessionCtx.Err() == nil && shutdownCtx.Err() == nil {
						releaseErr = retirePendingGeneration()
					}
				}
				if releaseErr == nil && sessionCtx.Err() == nil && shutdownCtx.Err() == nil {
					time.Sleep(time.Second)
					continue
				}
				if releaseErr != nil && !isRetryableTransportError(releaseErr) {
					status = stFailed
					noteLinkFailed()
				}
			} else if sessionCtx.Err() == nil && shutdownCtx.Err() == nil {
				logln("failed to activate inbox generation for", sessionID+":", activateErr)
				status = stFailed
				noteLinkFailed()
			}
			break
		}
		// Whatever the process this generation replaces left leased. A mid-turn message is
		// delivered exactly once and never re-delivered, so a process that died holding one
		// leaves a row nothing else will ever come back for; the control plane cannot answer for
		// it either, because a steer's outcome is only ever visible on this event stream. Done
		// before the engine starts, so the answer is in the transcript before anything the new
		// generation says — and never re-delivered, whatever the engine turns out to be.
		for _, stranded := range activated.AbandonedSteers {
			reportAbandonedSteer(stranded, job, emitFor, completeTurn)
		}
		// A claim that carries the import marker is a `orbit session import` first run: the
		// transcript is copied, replayed and settled before any engine exists. A refusal ends the
		// run here: runTranscriptImport already posted the reason (the session ends in Trash with
		// it), and what remains is the local half of stopping it, mirroring the
		// activation-failure path.
		if job.ImportSourceCwd != nil {
			// Captured before the round-trip that settles the import, the way completeTurn
			// captures it: the first message can claim this session while the import is still
			// landing, and that claim's permit is not this one's to release.
			importPermit := pool.permitGeneration(live)
			if err := runTranscriptImport(sessionCtx, t, job, execDir, emit, flushWithContext); err != nil {
				pool.engineStopped(live, engineGeneration)
				if releaseErr := retirePendingGeneration(); releaseErr != nil {
					logln("inbox generation cleanup after failed import for", sessionID+":", releaseErr)
				}
				status = stFailed
				break
			}
			// Import and warm-up are separate things. The transcript is placed where --resume will
			// read it and replayed as events, and that is everything an import produces — there is
			// no user turn behind this claim for an engine to run. So the engine belongs to the
			// first message, which claims this session again and resumes what was placed here;
			// spawning it now would take a residency slot and a resident process for a
			// conversation nobody has spoken to yet, once per imported transcript. The control
			// plane has already parked the session at AWAITING_INPUT (/import-result), so
			// releasing the permit and waiting cold leaves it exactly where a message can reach it.
			//
			// Gated on what the control plane says it did, not on the marker alone: one that does
			// not park the session leaves it RUNNING, and an engine is the only thing that could
			// then consume the next message. A control plane that has not learned to say so gets
			// the spawn it has always got.
			if job.ImportOnly {
				pool.engineStopped(live, engineGeneration)
				// Nothing was ever spawned for this claim, so no process is consuming this
				// session's inbox, and a release that does not land leaves a fence the next
				// activation replaces. It must not turn a settled import into a failed session.
				if releaseErr := retirePendingGeneration(); releaseErr != nil {
					logln("inbox generation cleanup after import for", sessionID+":", releaseErr)
				}
				pool.park(live, importPermit)
				logln(fmt.Sprintf("○ import %s settled (transcript replayed; no engine until the first message)", job.SessionID))
				continue
			}
		}
		engineCtx, engineCancel := context.WithCancel(sessionCtx)
		engineHandle := &engineStopHandle{cancel: engineCancel}
		engineStopMu.Lock()
		currentEngine = engineHandle
		engineStopMu.Unlock()
		if pool.engineStarted(live, engineGeneration, engineCancel) {
			engineCancel() // timer/LRU won while this engine was being reserved
		}
		st, ended, reload := runSessionProcess(engineCtx, shutdownCtx, t, job, leaseGeneration, execDir, scratch, emit, emitFor, setTurn, firstSpawn, bg, onCodexRateLimits, completeTurn, waitTurnPermit, markOwnershipLost)
		engineStopMu.Lock()
		if currentEngine == engineHandle {
			currentEngine = nil
		}
		engineStopMu.Unlock()
		// A failed turn is deliberately not acknowledged by its provider generation.
		// That process and every provider worker are joined now. Stop runner-owned
		// background work too, perform one stable event drain, then settle the exact
		// request before releasing the inbox generation or allowing a replacement.
		// Background work still emits past the provider's seal — the drain's kills among
		// it — until stopAll has joined it; seal its gate behind that, so the drain below
		// is stable and nothing it did not send can follow the acknowledgement.
		var terminalAckErr error
		terminalAckStatus := ""
		if ack, ok := pendingTerminalAck.load(); ok {
			bg.stopAll()
			bgEmissionGate.seal()
			if pool.permitGeneration(live) != ack.permitGeneration {
				terminalAckErr = fmt.Errorf("failed-turn terminal ack crossed its local permit generation")
				completions.settle(ack.request.TurnID, unansweredAtStop(terminalAckErr))
				localDetach()
			} else if flushErr := flushWithContext(turnAckCtx); flushErr != nil {
				terminalAckErr = flushErr
				completions.settle(ack.request.TurnID, unansweredAtStop(flushErr))
				if isLeaseOwnershipError(flushErr) {
					markOwnershipLost(flushErr)
				}
			} else {
				syncManagedVolume("a failed turn", execDir)
				var declared bool
				terminalAckStatus, declared, terminalAckErr = t.turnCompleteReporting(turnAckCtx, sessionID, ack.request)
				completions.settle(ack.request.TurnID, unansweredAtStop(terminalAckErr))
				if isLeaseOwnershipError(terminalAckErr) {
					markOwnershipLost(terminalAckErr)
				}
				// A turn refused or stopped for the region is put back in the queue, or rested, by a
				// control plane that knows the subtype, which then answers with the session's waiting
				// status rather than a terminal one (docs/claude-region-check-contract.md §10). This
				// run is over either way: its engine has stopped, and the next claim starts another.
				// Only a waiting status is that answer. A session whose cancel won the lock before the
				// report is answered RUNNING, which is the non-terminal answer below, and the run is
				// finalized as it always was, with the cancel's reason standing.
				regionReport := ack.request.Subtype == claudeRegionRefusedSubtype || ack.request.Subtype == claudeRegionStoppedSubtype
				regionHold := regionReport && (terminalAckStatus == stPending || terminalAckStatus == stAwaitingInput)
				// Under the session-release protocol the failure is the turn's, and the session is held for the
				// release this run sends once its engine and checkout are done with (session_release.go). Its
				// inbox generation is released below, as after any engine that stopped.
				if h := holdAfterReport(declared, terminalAckStatus, terminalAckErr); h != holdNone {
					if h == holdUnknown {
						logln("failed turn of", sessionID, "reported as its outcome, with no answer ("+terminalAckErr.Error()+"); the session may be held, so it ends by its release")
					} else {
						logln("failed turn of", sessionID, "reported as its outcome; the session is held for its release")
					}
					failedTurnHeld, hold = true, h
					terminalAckErr = nil
					status = stFailed
					pendingTerminalAck.clear(ack.request.TurnID)
				} else if terminalAckErr == nil && !terminalTurnCompleteStatus(terminalAckStatus) && !regionHold {
					terminalAckErr = fmt.Errorf("failed-turn turn-complete returned non-terminal status %q", terminalAckStatus)
				}
				if terminalAckErr == nil && !failedTurnHeld {
					terminalAckSettled = true
					status = terminalAckStatus
					pendingTerminalAck.clear(ack.request.TurnID)
					// Every terminal lifecycle transaction retires the generation; do not
					// issue a redundant release against an already-terminal Session. A
					// session held in the queue is not one: its generation is released
					// below, as after any engine that stopped.
					if terminalTurnCompleteStatus(terminalAckStatus) {
						leaseResetGeneration = ""
					}
				}
			}
		}
		engineCancel()
		// This engine's process tree is gone, so the background shells it launched are too.
		// Claude only writes a <task-notification> for a shell that ends on its own, so report
		// them here: an idle warm engine recycled by the timer/LRU otherwise leaves its `vite`
		// or watcher marked running forever, painting a parked session as busy for the rest of
		// its life. (A crash respawn also emits `resumed`, which resets the server's set.)
		bg.killEngineShells()
		evicted := pool.engineStopped(live, engineGeneration)
		// Retire before any cold wait, branch handling, or crash backoff. The HTTP inbox
		// handler can outlive cancellation of the Go request, so leaving this until the next
		// activation would let that detached poll consume a control turn with no receiver.
		// Over the link a fetch sent before the stop can still be served after it (the gateway
		// tries the backends for a few seconds). Nothing of this process fetches under the
		// generation any more (inbox_poller.go), and once the release lands the control plane
		// hands it nothing. A control plane that cannot be reached is waited out, not taken
		// for the session's failure: the release goes again until it lands, ahead of anything
		// else this session does (retireStoppedGeneration).
		if releaseErr := retireStoppedGeneration(); releaseErr != nil {
			logln("inbox generation cleanup after process stop failed for", sessionID+":", releaseErr)
			if sessionCtx.Err() == nil && shutdownCtx.Err() == nil {
				status = stFailed
				noteLinkFailed()
			}
			break
		}
		if terminalAckErr != nil {
			if !isLeaseOwnershipError(terminalAckErr) {
				logln("supervisor failed-turn turn-complete failed for", sessionID+":", terminalAckErr)
			}
			if sessionCtx.Err() != nil || shutdownCtx.Err() != nil {
				status = stCancelled
			} else {
				status = stFailed
			}
			break
		}
		if terminalAckSettled || failedTurnHeld {
			break
		}
		firstSpawn = false
		if evicted {
			// Silent warm recycle: the Orbit session stays AWAITING_INPUT. If a
			// claim raced the timer/LRU, active is already true and the next loop
			// transparently cold-resumes after releasing any lease the dying inbox
			// poll may have acquired; otherwise it sleeps cold.
			setTurn("")
			logln(fmt.Sprintf("○ interactive engine %s recycled (session remains resumable)", job.SessionID))
			continue
		}
		if sessionCtx.Err() != nil || shutdownCtx.Err() != nil {
			status = stCancelled
			break
		}
		if st == sessionProcessRegionRefused {
			status, finalizeSubtype = stFailed, claudeRegionRefusedSubtype
			break
		}
		if st == sessionProcessRegionStopped {
			status, finalizeSubtype = stFailed, claudeRegionStoppedSubtype
			break
		}
		if ended {
			status = st
			break
		}
		setTurn("") // 'resumed' is session-level, not part of any turn
		if reload {
			// The user changed the model / permission-mode mid-session: re-spawn with
			// --resume + the new flags (already applied to job.Agent). Not a crash, so
			// it doesn't consume the respawn budget. If the session is idle, leave it
			// cold rather than spawning a process that owns no active permit; its next
			// claim resumes directly with these updated flags. An account switch is the one
			// change that cannot wait for that claim: the conversation is carried now, so the
			// account the session left can be removed while it is idle.
			if !pool.isActive(live) {
				moveIdleSessionToItsAccount(job, execDir, scratch)
				continue
			}
			emit(evSystem, map[string]interface{}{"subtype": "resumed", "reason": "config_changed"})
			logln(fmt.Sprintf("interactive run %s — config changed; resuming with model=%s mode=%s", job.SessionID, job.Agent.Model, job.Agent.PermissionMode))
			continue
		}
		if st == sessionProcessCurrentWorkFenced {
			// Claude had accepted a CURRENT_WORK frame whose target result won before the
			// replay ACK. That generation was deliberately killed so the frame cannot become
			// the next turn. It is a protocol fence, not a crash, and must not spend the crash
			// respawn budget. If a new claim is already waiting, resume it on a clean process.
			if !pool.isActive(live) {
				continue
			}
			emit(evSystem, map[string]interface{}{"subtype": "resumed", "reason": "current_work_target_fence"})
			logln(fmt.Sprintf("interactive run %s — CURRENT_WORK target fence; resuming on a clean runtime", job.SessionID))
			continue
		}
		// Any unexpectedly dead engine may have taken an executable inbox
		// lease with it. Expire that lease before the cold replacement starts;
		// otherwise the at-least-once turn is invisible until the server's
		// five-minute deadline (most visible with a crashed ACP process).
		// An idle warm engine that exits unexpectedly simply becomes cold. Only an
		// active turn spends the crash-respawn budget.
		if !pool.isActive(live) {
			continue
		}
		// Unexpected crash — resume up to maxRespawns times, waiting between attempts.
		respawns++
		if respawns > maxRespawns {
			status = stFailed
			// The engine exited under the turn each time. An error it was ended with that has a code or kind says more.
			lastErrMu.Lock()
			if lastFailureCode == "" && lastErrorKind == "" && lastTurnFailure == nil {
				lastFailureCode = failureCodeEngineExited
			}
			lastErrMu.Unlock()
			break
		}
		emit(evSystem, map[string]interface{}{"subtype": "resumed", "attempt": respawns})
		logln(fmt.Sprintf("interactive run %s — %s exited unexpectedly; resuming (attempt %d)", job.SessionID, runtimeProvider(job), respawns))
		select {
		case <-sessionCtx.Done():
		case <-shutdownCtx.Done():
		case <-time.After(time.Duration(respawns) * crashRespawnBackoff):
		}
	}
	// A held failed turn is not turned into a stop by the teardown cancel its own report asked for: its release reports
	// the failure, and its commit is the permanent one (finalizeWorktreeReport).
	if ctx.Err() != nil && !terminalAckSettled && !failedTurnHeld {
		status = stCancelled
	}
	// Events the link gave up end the session as failed, with why (markEventsGivenUp), unless it was cancelled, settled
	// or lost to another process first.
	if givenUp := eventsGivenUp.Load(); givenUp != nil && ctx.Err() == nil && !terminalAckSettled && !failedTurnHeld && !ownershipLost.Load() {
		status = stFailed
		finalizeSubtype = ""
		lastErrMu.Lock()
		lastErrorMessage = (*givenUp).Error()
		// The run ends on the runner's reason, not the engine's: no turn's classification describes it.
		lastTurnFailure, lastTurnAdmission, lastTurnNothingRan = nil, nil, nil
		lastFailureCode, lastErrorKind = failureCodeEventsGivenUp, ""
		lastErrMu.Unlock()
	}
	// Stop and join runner-owned background work before the final event drain and
	// before any git snapshot/commit/removal. Otherwise a `!cmd &` can write the
	// checkout after finalizeWorktree reported it clean (or after it was removed).
	bg.stopAll()
	// Provider and background emitters are joined above. Seal as the final local
	// backstop, then drain the now-stable buffer before any server finalization.
	emissionGate.seal()
	bgEmissionGate.seal()
	stopEventFlusher()
	if leaseResetGeneration != "" {
		if err := retirePendingGeneration(); err != nil {
			logln("final inbox lease release failed for", sessionID+":", err)
		}
	}

	if err := flushWithContext(eventCtx); err != nil && !isLeaseOwnershipError(err) {
		logln("final event flush failed for", sessionID+":", err)
	}
	if ownershipLost.Load() {
		logln(fmt.Sprintf("⏏ interactive run %s — detached after lease ownership changed", job.SessionID))
		return
	}
	if terminalAckSettled {
		// /turn-complete already committed the terminal lifecycle and retired its
		// inbox generation. Terminal takeover is intentionally forbidden, so do not
		// reinterpret its expected 409 as ownership loss or run stale finalization.
		// The wrapper keeps the local permit/worktree fence until pool.finish.
		logln(fmt.Sprintf("■ interactive run %s — failed turn terminal acknowledgement settled", job.SessionID))
		return
	}

	// Graceful drain: the runner is shutting down and this wasn't a real cancel/end (a
	// UI cancel sets ctx.Err; an end/crash sets stSucceeded/stFailed). Leave the session
	// AWAITING_INPUT — skip complete — so the next runner reclaims and --resumes it. Its
	// in-flight turn, if any, already finished and acked during the drain.
	if shutdownCtx.Err() != nil && ctx.Err() == nil && status == stCancelled {
		logln(fmt.Sprintf("⏸ interactive run %s — detached for shutdown (resumable)", job.SessionID))
		return
	}
	// Ownership loss must also abort a confirmation/finalize retry already in
	// progress. ownershipCtx deliberately ignores an ordinary UI cancel, so normal
	// terminal cleanup still gets its independent finalization budget.
	finalizeCtx, cancelFinalize := contextWithStopGrace(ownershipCtx, shutdownCtx, finalizeRunShutdownGrace)
	defer cancelFinalize()
	// Check the process fence before touching the shared git worktree. /finalize checks it
	// again transactionally, but computing its payload can itself commit a park checkpoint.
	var confirmation takeoverResponse
	confirmErr := retryTakeoverTurnLeases(finalizeCtx, func(attemptCtx context.Context) error {
		var err error
		confirmation, err = t.takeoverTurnLeases(attemptCtx, job.SessionID, t.leaseOwner)
		return err
	})
	if isLeaseOwnershipError(confirmErr) {
		markOwnershipLost(confirmErr)
		logln(fmt.Sprintf("⏏ interactive run %s — detached before stale worktree finalization", job.SessionID))
		return
	}
	if confirmErr != nil {
		logln("run ownership confirmation failed for", job.SessionID+":", confirmErr)
		return
	}
	if ownershipLost.Load() || !pool.beginFinalization(finalizeCtx, live) {
		logln(fmt.Sprintf("⏏ interactive run %s — detached before local worktree finalization", job.SessionID))
		return
	}

	// Finalize the session's worktree (when isolated): commit the work onto its branch and
	// compute the diff, so the branch is usable for a manual merge even after the checkout
	// is removed. The finalize commit doubles as a *park checkpoint* for a resumable end —
	// tagged for undo-on-resume rather than permanent.
	//
	// Finalization does NOT remove the checkout, and nothing on this path does. The server's
	// keepCheckout=false says the checkout has become ELIGIBLE for reclamation — Complete, Move
	// to Trash, a successfully completed task — not that it has to go now; Open resumable ends
	// (idle-park, user-end, cancel) are not eligible, and only gcResumableCheckouts takes one of
	// those, by rules of its own, once the disk is short. Everything git tracks is on the
	// branch by this point, but `add -A` honours .gitignore, so removing the directory also
	// discards what is expensive and untracked (node_modules, generated clients) and charges the
	// next session on this repository a full rebuild — a real cost paid to reclaim disk that may
	// not be short. gcWorktrees is the single deleter of an eligible checkout: it re-asks this same
	// server judgement every pass and acts on it only under disk pressure or its retention cap. That
	// also means a checkout THIS function could not remove — every `return` above, lease loss in
	// particular — is reclaimed by a later sweep instead of leaking until the process restarts.
	//
	// One exception, below, once the end is reported: a wiki chat or a task's pinned run whose branch is
	// still at its pinned commit and whose checkout is clean (dropEmptyPinnedBranch; wiki contract
	// chat.branch, design §5.2). It has nothing to lose — no commit of its own, nothing uncommitted — and
	// it would otherwise leave an unmerged branch behind every run that only read code, which reads as
	// abandoned work. A run that comes back loses nothing either: its pin is frozen, so its next claim forks the same commit.
	finalizeRequest := RunFinalizeRequest{Status: status, IsolationStatus: job.IsolationStatus, RuntimeSessionID: currentRuntimeSessionID(job)}
	// Carry the failure reason onto the session record. Only on failure: the
	// apiserver writes `error` straight through, so attaching a recovered-from
	// error to a successful run would mislabel it.
	if status == stFailed {
		lastErrMu.Lock()
		finalizeRequest.Error = lastErrorMessage
		finalizeRequest.FailureCode = lastFailureCode
		finalizeRequest.Failure, finalizeRequest.Admission = lastTurnFailure, lastTurnAdmission
		if finalizeRequest.Failure == nil && lastErrorKind != "" {
			finalizeRequest.Failure = &RunFailure{Kind: lastErrorKind}
		}
		if runtimeProvider(job) != providerCodex || lastFailureCode != failureCodeEngineStartTimeout {
			finalizeRequest.NothingRan = runStartNothingRan(lastFailureCode, handedSinceTurnEnd)
		} else if finalizeRequest.Admission == nil {
			finalizeRequest.Admission = runStartAdmission(lastFailureCode, producedSinceTurnEnd)
		}
		if lastTurnNothingRan != nil {
			finalizeRequest.NothingRan = lastTurnNothingRan
		}
		lastErrMu.Unlock()
		finalizeRequest.Subtype = finalizeSubtype
	}
	if runtimeProvider(job) == providerClaude {
		finalizeRequest.ClaudeSessionID = job.SessionUUID
	}
	// Agent-First Landing (§6.4, §9.2): CANDIDATE_COMMIT / read-only gate & verifier sessions must
	// never turn mutations into a branch; enforce CHECK_MUTATED_TREE instead.
	if isCandidateCommit(job) || isLandingReadOnlySession(job) {
		finalizeCandidateCheckout(job, &finalizeRequest)
	} else {
		// A codeless run's detached checkout goes, or becomes job.WT on its branch, before the report is made.
		if job.Detached != nil {
			finalizeCodelessCheckout(job)
		}
		if job.WT != nil {
			captureStatus := status
			if confirmation.MoveSyncID != "" {
				// Use the same fast checkpoint whether the end arrived by inbox or heartbeat.
				captureStatus = stCancelled
			}
			finalizeWorktreeReport(&finalizeRequest, job.SessionID, job.WT, captureStatus)
		}
	}
	if confirmation.MoveSyncID != "" {
		finalizeRequest.MoveSyncReport = pushReleasedSession(finalizeCtx, confirmation.MoveSyncID, job, &finalizeRequest)
	}
	// The finalize commit and the engine's last writes are on the volume before the end is reported.
	syncManagedVolume("the session's end", execDir)
	// The release under the session-release protocol, the finalize under the old one (session_release.go endRun).
	protocol, err := endRun(finalizeCtx, t, job.SessionID, finalizeRequest, hold)
	if isLeaseOwnershipError(err) {
		markOwnershipLost(err)
		logln(fmt.Sprintf("⏏ interactive run %s — detached before stale finalization", job.SessionID))
		return
	}
	if err != nil {
		logln("run finalization failed for", job.SessionID+":", err)
	} else {
		if protocol == "release" {
			logln(fmt.Sprintf("■ interactive run %s → %s (released)", job.SessionID, status))
		} else {
			logln(fmt.Sprintf("■ interactive run %s → %s", job.SessionID, status))
		}
		// After the end is on the record and still inside the finalization fence, so no claim of this
		// session can be setting its checkout up meanwhile. A finalize that failed keeps everything: the
		// branch is then the only record of what the run was on.
		if !ownershipLost.Load() && confirmation.MoveSyncID == "" {
			dropEmptyPinnedBranch(job)
		}
	}
}

// builtinTaskTools are Claude's built-in task/todo tools. They are disabled for
// every session because they collide with Orbit's own mcp__orbit__task_* tools:
// an agent asked to "create tasks" reaches for these, but their todos live only in
// the claude process and never reach Orbit's database, so the tasks never show in
// the UI. Disabling them forces all task work through the orbit MCP server.
// Both families are listed because claude has shipped this feature under two names
// across versions; denying a name the installed claude does not have is a no-op, while
// missing the one it does have fails silently.
var builtinTaskTools = []string{
	"TaskCreate", "TaskUpdate", "TaskGet", "TaskList", "TaskOutput", "TaskStop",
	"TodoWrite", "TodoRead",
}

// builtinSubAgentTools are Claude's own sub-agent tool, under the two names it has had. They are disabled in a session
// that is served Orbit's delegate (claude_spawn.go), which is the door for the same request that records the work and
// brings its result back (design D1). Denying a name the installed claude does not have is a no-op.
var builtinSubAgentTools = []string{"Agent", "Task"}

// withBuiltinTaskToolsDisallowed appends builtinTaskTools to the agent's configured
// disallow list, de-duplicated and order-stable.
func withBuiltinTaskToolsDisallowed(configured []string) []string {
	seen := make(map[string]bool, len(configured)+len(builtinTaskTools))
	out := make([]string, 0, len(configured)+len(builtinTaskTools))
	for _, t := range append(append([]string{}, configured...), builtinTaskTools...) {
		if t != "" && !seen[t] {
			seen[t] = true
			out = append(out, t)
		}
	}
	return out
}

// envWithAgent returns the runner's own environment with the agent's custom env vars
// layered on top. Shared by the claude process and `!`-shells so a command run either
// way sees the same configured environment.
//
// The keys stripped here are the ones that say what a process IS — which session, which agent,
// which task, and (for a runner-hosted job) which job — because the runner states those itself
// where they apply and a caller's claim about them is a claim it has no business making. Every
// one of them is put back by the spawn site that knows, not by the caller.
func sessionContextEnvKey(key string) bool {
	switch strings.ToUpper(key) {
	case "ORBIT_SESSION_ID", "ORBIT_AGENT_ID", "ORBIT_TASK_ID", envSpawnDepth,
		envMCPOrchestration, envOrchestrationToken, envMCPPermissionPrompt, envBgJobID, envScheduleRun, envSessionRole:
		return true
	default:
		return false
	}
}

func envWithAgent(agentEnv map[string]string) []string {
	// New provider processes must not inherit a stale orchestration credential from
	// launchd/the runner or from agent-configured environment. Their MCP child reads
	// the private session file and refreshes it lazily instead. Already-running
	// providers retain the environment fallback for compatibility. A person's own
	// credential is dropped from both sources too, and the process is marked as the
	// runner's (runnerChildEnv).
	env := make([]string, 0, len(os.Environ())+len(agentEnv))
	for _, entry := range os.Environ() {
		key, _, _ := strings.Cut(entry, "=")
		if !sessionContextEnvKey(key) {
			env = append(env, entry)
		}
	}
	for k, v := range agentEnv {
		// ORBIT_HOME selects the owner-wide runner config and private session
		// credential store. It is runner context, not an agent-customizable value.
		// EqualFold also preserves this rule on Windows, whose environment keys are
		// case-insensitive.
		if sessionContextEnvKey(k) || strings.EqualFold(k, "ORBIT_HOME") {
			continue
		}
		env = append(env, k+"="+v)
	}
	return runnerChildEnv(env)
}

func runSessionProcess(ctx context.Context, shutdownCtx context.Context, t *Transport, job *ClaimedSession, leaseGeneration, execDir, scratchDir string, emit emitFn, emitFor emitTurnFn, setTurn func(string), firstSpawn bool, bg *bgTailer, onCodexRateLimits codexRateLimitSink, completeTurn turnCompleter, waitTurnPermit turnPermitWaiter, onLeaseLost leaseLossHandler) (string, bool, bool) {
	// A run whose checkout setupWorktree refused (a pinned commit it cannot stand on, or on a managed
	// runner a damaged repository) gets no engine at all. The refusal is this run's error, reported
	// the way an engine that cannot start is reported just below.
	if r := job.SourceRefusal; r != nil {
		reason, _ := r.Detail["reason"].(string)
		emit(evError, map[string]interface{}{"message": r.Code + ": " + reason})
		return stFailed, true, false
	}
	// A Drive chat's engine starts only in the drive as it is mounted now (drive_chat_cwd.go, S7a): no link, a dangling
	// one, a mount point whose daemon is gone or a connection that died fail the turn, and nothing is made in its place.
	// Asked at every engine start, never kept: the next message finds the drive back.
	if isDriveChat(job) {
		if refusal := driveChatCwdRefusal(execDir); refusal != "" {
			emit(evError, errorEvent(refusal, failureCodeWorkDirUnusable))
			return stFailed, true, false
		}
		ensureDriveChatUploadsDir(job.SessionID)
	}
	provider := runtimeProvider(job)
	// An engine this runner knows but has no session driver for gets no engine either: nothing is
	// installed or started for a session it cannot run. The control plane hands a Cursor CLI session
	// only to a runner that declares it (cursorDeclared), so this is the two of them disagreeing, and it
	// is said rather than run as some other engine.
	if providerRuntimeFor(provider).run == nil {
		name := provider
		if spec, ok := specFor(provider); ok {
			name = spec.name
		}
		emit(evError, errorEvent(name+" sessions cannot run on this Orbit runner yet: it has no session driver for them. Update the runner, then try again.", failureCodeRunnerTooOld))
		return stFailed, true, false
	}
	// The dsh preparer owns fixed-version installation and credential preflight.
	// Its ACP handshake alone cannot validate an API key.
	if provider == providerDsh {
		return providerRuntimeFor(provider).run(sessionProcessArgs{
			ctx: ctx, shutdownCtx: shutdownCtx, t: t, job: job, leaseGeneration: leaseGeneration,
			execDir: execDir, scratchDir: scratchDir, emit: emit, emitFor: emitFor, setTurn: setTurn,
			firstSpawn: firstSpawn, bg: bg, completeTurn: completeTurn,
			waitTurnPermit: waitTurnPermit, onLeaseLost: onLeaseLost,
		})
	}
	// A Claude turn that would talk to Anthropic while this runner's connection to it is in a region
	// Anthropic does not offer Claude in is not started (claude_region.go): nothing is installed or
	// spawned for it, and the run ends with the refusal as its error, under its own subtype.
	if refusal := claudeRegionRefusal(ctx, job); refusal != "" {
		emit(evError, map[string]interface{}{"message": refusal})
		return sessionProcessRegionRefused, true, false
	}
	// The engine CLI is installed on demand, so this is where a runner that has never
	// run this provider gets it — and where a machine that can't (no consent, install
	// failed, installed but signed out) fails with something actionable instead of a
	// raw "failed to spawn" from exec. ended=true so we don't respawn.
	if msg := ensureEngine(ctx, provider, func(note string) {
		emit(evAssistant, map[string]interface{}{"text": note})
	}); msg != "" {
		if msg == engineSignedOutMessage(provider) { // installed just now, and nobody has signed it in
			emit(evError, signedOutEvent(msg))
		} else {
			emit(evError, errorEvent(msg, failureCodeEngineNotInstalled))
		}
		return stFailed, true, false
	}
	// Signed out is the other way a session can't run, and the engine's own report of it
	// is no use: codex answers a missing login with two rounds of five reconnects and a raw
	// "401 Unauthorized" twenty seconds later, which reads as a network problem. Ask before
	// spawning instead.
	//
	// Every spawn, not just the session's first. This used to run under `firstSpawn`, which
	// is false for a resume or a reclaim — the two cases where the credentials are most
	// likely to have died, because the last time anything checked them was whenever the
	// session last ran, hours or days ago. A local probe per engine start is cheap next to
	// what it replaces.
	//
	// Asked of the account the engine will run on: a Codex session can be on one of the machine's
	// other accounts, and one that has run keeps the account it started on — unless the control plane
	// moved it off an account whose usage limit stopped it, when its thread follows it first.
	preflightEnv := job.Agent.Env
	if provider == providerCodex {
		if moved, err := moveCodexThreadToClaimedAccount(job, scratchDir, execDir); err != nil {
			logln("codex session", job.SessionID, "stays on its account: moving its thread failed:", err)
		} else if moved {
			logln("codex session", job.SessionID, "moved to the account its claim names")
		}
		preflightEnv = codexSessionAccountEnv(job.Agent.Env, scratchDir)
	}
	if msg := engineAuthPreflight(provider, preflightEnv); msg != "" {
		emit(evError, signedOutEvent(msg))
		// The engine probe the Providers page reads can be minutes old and still say Signed in. Re-probe
		// and beat now (noteEngineSignedOut), as for an Antigravity sign-in agy refuses, rather than leave
		// the page contradicting this refusal until the next refresh.
		noteEngineSignedOut()
		return stFailed, true, false
	}
	return providerRuntimeFor(provider).run(sessionProcessArgs{
		ctx: ctx, shutdownCtx: shutdownCtx, t: t, job: job, leaseGeneration: leaseGeneration,
		execDir: execDir, scratchDir: scratchDir, emit: emit, emitFor: emitFor, setTurn: setTurn,
		firstSpawn: firstSpawn, bg: bg, onCodexRateLimits: onCodexRateLimits,
		completeTurn: completeTurn, waitTurnPermit: waitTurnPermit, onLeaseLost: onLeaseLost,
	})
}

// How often the shutdown drain re-checks whether the in-flight turns have finished.
const drainPollInterval = 150 * time.Millisecond

// watchShutdownDrain is one claude supervisor's runner-shutdown watcher. It stops the inbox
// poller (no new turns), gives whatever is already in flight `timeout` to finish and ack, and
// then tears the process down via procCancel. In flight is what was fed to claude — `pending`
// empties as the stdout reader acks each `result` — and a shell turn the runner is running
// itself, a `!cmd` or an EXECUTABLE acceptance command, counted in `shells` until its
// turn-complete is sent. The caller detaches without finalizing, so the next runner reclaims
// and --resumes. An idle session (nothing in flight) detaches at once.
//
// A shell turn used to count for nothing here: the drain found `pending` empty and tore the
// process down at once, killing the command mid-run. It gets the same budget as a turn in the engine.
//
// A turn still unfinished at the deadline loses its process without a result of its own, so it
// is marked interrupted in the transcript first. Otherwise the reply simply stops: the last
// thing the user sees is a half-finished thought or a tool call whose output never came, and
// nothing distinguishes that from the agent still thinking. The control plane then re-delivers
// the turn as a "carry on from where you were interrupted" prompt, so the marker is also what
// makes the repeated work that follows it legible.
//
// Returns as soon as the process is gone on its own (procCtx done): there is nothing left to
// tear down, and that turn's own crash path — not this one — owns what to report.
func watchShutdownDrain(procCtx, shutdownCtx context.Context, pending <-chan string, shells *atomic.Int32,
	timeout time.Duration, pollCancel, procCancel context.CancelFunc,
	emit emitFn, sessionID string) {
	select {
	case <-procCtx.Done():
		return
	case <-shutdownCtx.Done():
	}
	pollCancel()
	tk := time.NewTicker(drainPollInterval)
	defer tk.Stop()
	// The owner's Update Now cuts a turn in the engine at once (stopDrainBudget); a shell turn the
	// runner runs itself — a `!cmd`, an acceptance command — still gets
	// the whole drain.
	turnDeadline := time.After(stopDrainBudget(shutdownCtx, timeout))
	deadline := time.After(timeout)
	for len(pending) > 0 || shells.Load() > 0 {
		select {
		case <-tk.C:
			continue
		case <-procCtx.Done():
			return
		case <-turnDeadline:
			turnDeadline = nil
			if len(pending) == 0 {
				continue
			}
		case <-deadline:
		}
		emit(evInterrupt, stopInterruptPayload(shutdownCtx))
		if stoppingForUpdateNow(shutdownCtx) {
			logln("update now for", sessionID+"; interrupting the turn in flight")
		} else {
			logln("drain timeout for", sessionID+"; tearing down mid-turn")
		}
		procCancel()
		return
	}
	procCancel()
}

// Internal provider-generation outcome. It never crosses the runner API; the supervisor uses it
// to replace a deliberately fenced Claude process without charging the crash-respawn budget.
const sessionProcessCurrentWorkFenced = "CURRENT_WORK_TARGET_FENCED"

// Internal provider-generation outcome, like the one above: the run's Claude turn was refused for
// the region before any engine was spawned (claude_region.go). The supervisor finalizes it FAILED
// with the refusal's subtype.
const sessionProcessRegionRefused = "CLAUDE_REGION_REFUSED"

// Internal provider-generation outcome, like the two above: a confirmed flip stopped the turn the
// engine was running (claude_region.go). The stopped turn's own report normally ends the run; when
// it could not be handed over, the supervisor finalizes the run FAILED with the stop's subtype,
// which a control plane that knows it rests rather than fails.
const sessionProcessRegionStopped = "CLAUDE_REGION_STOPPED"

// pushLiveDiff reports the worktree as it stands now, with no turn to carry it. It only reads the
// checkout (liveDiff stages into a throwaway index), so it is safe whatever the engine is doing.
func pushLiveDiff(t *Transport, job *ClaimedSession) {
	liveFiles, livePatches := liveDiff(job.WT)
	liveBaseSha := job.WT.baseSha()
	if err := t.diffResult(job.SessionID, DiffResultRequest{
		ChangedFiles:  liveFiles,
		ChangedDiff:   livePatches,
		BaseSha:       liveBaseSha,
		WorktreeDirty: worktreeIsDirty(job.WT),
		BranchSha:     effectiveBranchSha(job.WT), BranchCommits: branchCommits(job.WT),
		BranchMerged:   branchMergedInto(job.WT),
		WorktreeBranch: currentBranch(job.WT),
	}); err != nil {
		logln("diff-result failed for", job.SessionID+":", err)
	}
}

// runClaudeSessionProcess spawns ONE claude process and drives it until the session
// ends (an 'end' turn closes stdin) or the process exits. Returns (status, ended,
// reload). ended=false means the caller should re-spawn: reload=true for a requested
// model/permission-mode change, reload=false for an unexpected crash.
func runClaudeSessionProcess(ctx context.Context, shutdownCtx context.Context, t *Transport, job *ClaimedSession, leaseGeneration, execDir, scratchDir string, emit emitFn, emitFor emitTurnFn, setTurn func(string), firstSpawn bool, bg *bgTailer, completeTurn turnCompleter, waitTurnPermit turnPermitWaiter, onLeaseLost leaseLossHandler) (string, bool, bool) {
	// Reset turn attribution for this (possibly re-spawned) process: events before
	// the first turn is (re-)fed — claude's system/init — are session-level (null).
	setTurn("")
	// Set when an inbox 'reload' turn asks us to re-spawn with a new model/mode.
	var reloadRequested atomic.Bool
	// Set by the stdout reader on the first stream-json message. A process that exits
	// without ever producing one never got past its own startup, so its exit is a
	// refusal, not a crash (see startupRefusal).
	var sawOutput atomic.Bool
	// Set by the stderr reader when claude refuses the --session-id we asked it to open
	// because that id already names a conversation (see sessionIDInUse).
	var sessionIDTaken atomic.Bool
	if !firstSpawn {
		// claude keeps the conversation in a local file keyed by cwd + session id, which this
		// machine may simply not have: the session's first spawn on a different runner, a wiped
		// ~/.claude, a moved worktree. Orbit still has every event, so rebuild the file instead
		// of letting --resume fail with "No conversation found with session ID".
		//
		// The rebuild is also the only thing that can answer whether a continuation is possible
		// here at all, and the claim is not evidence for it: `Reclaimed` with stored events, or a
		// revival, both mean "a conversation exists" — but an engine that started and died leaves
		// events and no conversation, and on this machine there may be neither a file nor a
		// replayable message to put back. Continuing nothing is fatal in a way nothing downstream
		// repairs: claude exits without a reply, the turn ends as error_during_execution, and
		// every later claim repeats it. Open the conversation instead. The reverse mistake is
		// already recoverable — claude answers "Session ID ... is already in use" and
		// sessionIDTaken below turns that into a resume — so this direction is the one to be
		// wrong in.
		if !ensureClaudeTranscript(ctx, t, job, execDir, emit) {
			firstSpawn = true
		}
	} else {
		// A conversation opened here is not one a later respawn may take for left behind.
		settleMachineMoveArrival(job.SessionID)
	}
	// Set while the conversation this process continues was compacted or resumed and no message has carried
	// the note that says so yet (context_reset_note.go): from the start for a resume, and on each compaction.
	var contextReset atomic.Bool
	contextReset.Store(!firstSpawn)
	// The runnable headless slash commands and skills this Claude process announces on `system`/`init`
	// (claude_slash.go): distinguishes real commands/skills from prose starting with `/help`, `/login`, etc.
	var sessionSlash claudeSessionSlashCommands
	args := claudeCommandArgs(job, scratchDir, firstSpawn)
	// This process's one chance to put an engine that settles below the Auto it is spawned with back in
	// Auto, judged on its first init frame (claude_mode_correction.go).
	modeFix := newClaudeModeCorrection(args)
	// What this process's running totals start from, read from the transcript --resume is about to
	// read, before it reads it: every completion it sends carries it (claude_running_totals.go).
	runningTotals := claudeRunningTotals(job, execDir, firstSpawn)

	procCtx, procCancel := context.WithCancel(ctx)
	defer procCancel()
	// pollCtx gates only the inbox poller. On runner shutdown we cancel it to stop
	// pulling new turns WITHOUT tearing down claude, so an in-flight turn can finish and
	// ack before we detach. It derives from procCtx, so procCancel also stops the poller.
	pollCtx, pollCancel := context.WithCancel(procCtx)
	defer pollCancel()
	proc, err := spawnClaude(procCtx, job, execDir, args)
	if err != nil {
		emit(evError, errorEvent("failed to spawn claude: "+err.Error(), failureCodeEngineStartFailed))
		return stFailed, true, false // a spawn failure won't be fixed by respawning
	}
	writeClaudeSessionMeta(scratchDir, job, execDir)
	// The resident runtime for this session: the child, its generation and phase, and the
	// bounded single-writer queue every frame to its stdin goes through (claude_runtime.go).
	rt := newClaudeRuntime(proc)
	defer rt.close()
	cmd, stdout, stderr := proc.cmd, proc.stdout, proc.stderr
	// The shell calls the CLI has open, for a stop to end the commands it cuts (claude_turn_commands.go).
	shellCalls := &openShellCalls{tools: claudeShellTools}

	var stderrWg sync.WaitGroup
	stderrWg.Add(1)
	go func() {
		defer stderrWg.Done()
		s := bufio.NewScanner(stderr)
		s.Buffer(make([]byte, 0, 64*1024), 4*1024*1024)
		for s.Scan() {
			line := stripANSI(s.Text())
			if sessionIDInUse(line) {
				sessionIDTaken.Store(true)
			}
			emit(evSystem, map[string]interface{}{"stderr": line + "\n"})
		}
	}()

	pending := make(chan string, 8) // message turnIds fed but not yet resulted (FIFO)
	var shellsInFlight atomic.Int32 // runner shell turns running, until their turn-complete is sent
	// An interrupt asked of this engine and not yet answered (the interrupt arm below).
	var interruptAsked atomic.Bool
	// The generation's inbox: what fetches its turns, and the turnIds being processed (dedup
	// lease re-delivery).
	inbox := newInboxPoller(t, job.SessionID, leaseGeneration)
	inbox.holdTurns(waitTurnPermit, job, completeTurn) // a turn waiting for its permit does not stop the inbox being read
	defer inbox.close()
	// Exact Orbit executable turn owned by this Claude generation. It is separate from the
	// transcript attribution cursor: the poller and stdout reader use it as one linearization
	// boundary for target-bearing steer commit versus target result.
	var activeOrbitMu sync.Mutex
	activeOrbitTurnID := ""
	// How far each user message got on its way into the conversation, and what the CLI's
	// replays (--replay-user-messages) answer (claude_delivery.go).
	deliveries := &deliveryLedger{}
	// reportDelivery publishes one message's delivery state. The turn is named in the
	// payload rather than left to the event's own attribution: a delivery settles on the
	// writer's schedule, not the conversation's, so the turn in progress when it settles
	// is often a different one. Several goroutines settle a message's states and nothing
	// orders them, so the reports go out one at a time and never move a turn backwards.
	reportDelivery := orderedDeliveryReports(func(turnID string, state deliveryState, reason string, retryable bool) {
		p := map[string]interface{}{"turnId": turnID, "delivery": string(state)}
		if reason != "" {
			p["reason"] = reason
			p["retryable"] = retryable
		}
		emit(evUserDelivery, p)
	})
	// How the receipt watcher below files `written` (fileWrittenReport). Read once per process, here
	// rather than on each watcher's goroutine, so a test that swaps it for one run never races a watcher
	// another run left behind.
	fileWritten := fileWrittenReport
	// requeueSteer takes a steer back before it has been offered to anything and files it as the
	// ordinary queued message it would have been had it arrived a moment later.
	//
	// Deliberately silent — no `user` event, no delivery report. Nothing has been said about this
	// message yet (the refusal below is what would have opened its bubble), so the delivery that
	// eventually runs it writes the one bubble it ever gets. Announcing it here would leave a
	// second one behind, showing what the person sent twice. Same reasoning as codex's requeue.
	requeueSteer := func(resp *RunInboxResponse) {
		requeueSteerTurn(resp.TurnID, job, completeTurn)
		inbox.clearInflight(resp.TurnID)
	}
	refuseSteer := func(resp *RunInboxResponse, cause error, retryable bool) {
		emitFor(resp.TurnID, evUser, map[string]interface{}{
			"text": resp.Content, "delivery": string(deliveryFailed), "steer": true,
		})
		reportDelivery(resp.TurnID, deliveryFailed, cause.Error(), retryable)
		settleSteerTurn(resp.TurnID, cause, job, completeTurn)
		inbox.clearInflight(resp.TurnID)
	}
	steerTargetCause := func(resp *RunInboxResponse) error {
		if rt.currentPhase() != phaseWaiting || activeOrbitTurnID == "" {
			return errNoTurnToSteer
		}
		if resp.TargetTurnID != "" && resp.TargetTurnID != activeOrbitTurnID {
			return errCurrentWorkTargetEnded
		}
		return nil
	}
	endedCh := make(chan struct{})
	var endOnce sync.Once
	endSession := func() {
		endOnce.Do(func() {
			close(endedCh)
			rt.close()
		})
	}

	// A confirmed flip of Claude's connection to Anthropic into a region Anthropic does not offer Claude in stops
	// the turn this engine is running, when its turns talk to Anthropic (claude_region.go, owner decision ④); a
	// turn on another provider's key goes on. The stop takes the turn whose result the stdout reader is waiting
	// for, under the lock its frame was committed under, so neither the reader nor the poller touches it again,
	// and kills the process. The account of what the process owed, after it, answers that turn with the stopped
	// sentence (stopRegionTurn). A turn the engine is running on its own (engineOwnTurn) has no turn of Orbit's to
	// answer: the process is killed all the same, and the run ends under the stop's subtype. With neither — the
	// engine idle, or a `!` shell or an acceptance command running in its place — a stop changes nothing.
	regionStops := make(chan string, 1)
	// engineOwnTurn: the engine is producing a turn no message of Orbit's is waiting for — a Monitor's wake, a
	// background task reporting in — as the stdout reader sees it: output with nothing in `pending`, until a
	// `result` ends it.
	var engineOwnTurn atomic.Bool
	if check := claudeRegion.Load(); check != nil && claudeTurnIsAnthropicBound(job.Agent.Env) {
		unregister := check.register(func(sentence string) {
			select {
			case regionStops <- sentence:
			default: // one is on its way already
			}
		})
		defer unregister()
	}
	// A Drive chat's drive going away or mounted again under a running turn stops that turn the same way
	// (drive_chat_cwd.go, S7b): watchDriveUnderTurn looks while a turn runs and sends the S7a sentence here. The
	// stopped turn is answered FAILED with it (stopDriveTurn), as any failed turn ends the run, and the next message
	// resumes the conversation in a fresh engine, or is refused while the drive is still gone. Only a Drive chat has
	// a watcher.
	driveStops := make(chan string, 1)
	var regionStopMu sync.Mutex
	regionStoppedTurn, regionStoppedWith := "", ""
	stoppedForDrive := false
	regionStopCtx, endRegionStops := context.WithCancel(procCtx)
	defer endRegionStops()
	regionStopDone := make(chan struct{})
	driveWatchDone := make(chan struct{})
	if isDriveChat(job) {
		go func() {
			defer close(driveWatchDone)
			watchDriveUnderTurn(regionStopCtx, cmd.Process.Pid, execDir,
				func() bool { return len(pending) > 0 || engineOwnTurn.Load() },
				func(sentence string) {
					select {
					case driveStops <- sentence:
					default: // one is on its way already
					}
				})
		}()
	} else {
		close(driveWatchDone)
	}
	go func() {
		defer close(regionStopDone)
		for {
			var sentence string
			drive := false
			select {
			case <-regionStopCtx.Done():
				return
			case sentence = <-regionStops:
			case sentence = <-driveStops:
				drive = true
			}
			activeOrbitMu.Lock()
			turnID := ""
			select {
			case turnID = <-pending:
			default:
			}
			if turnID != "" && activeOrbitTurnID == turnID {
				activeOrbitTurnID = "" // a steer has no turn to join now
			}
			activeOrbitMu.Unlock()
			if turnID == "" && !engineOwnTurn.Load() {
				continue
			}
			regionStopMu.Lock()
			regionStoppedTurn, regionStoppedWith, stoppedForDrive = turnID, sentence, drive
			regionStopMu.Unlock()
			if turnID != "" {
				logln("stopping turn", turnID, "of", job.SessionID+":", sentence)
			} else {
				logln("stopping the turn", job.SessionID, "is running on its own:", sentence)
			}
			procCancel()
			return
		}
	}()

	// Inbox poller: pulls turns and acts immediately so interrupt/end land mid-turn.
	pollDone := make(chan struct{})
	go func() {
		defer close(pollDone)
		// Buffered `!`-shell output: each shell turn appends command+output here; the next
		// real message prepends + clears it so claude sees it as context (CLI `!` semantics).
		// Poller-goroutine-local (no lock), and intentionally lost on respawn.
		var pendingShellCtx []string
		// Whether this spawn has asked the engine to name the session (session_naming.go).
		namingAsked := false
		for pollCtx.Err() == nil {
			resp, err := inbox.next(pollCtx)
			if err != nil {
				if pollCtx.Err() == nil && isLeaseOwnershipError(err) {
					onLeaseLost(err)
				}
				return
			}
			if pollCtx.Err() != nil {
				return // drain raced a pulled turn: drop it (the next runner re-delivers)
			}
			switch resp.Kind {
			case "message", "steer":
				// A steer is a user message for the turn that is ALREADY running: the server
				// hands it over only while an executable turn holds the slot, and it goes
				// down the same stdin to the same process, to be folded into that turn at
				// the engine's next tool boundary. Everything that belongs to the turn it
				// joins — the active-turn permit, the attribution cursor, the ack queue that
				// a `result` pops — therefore stays with that turn and is not touched here.
				steer := resp.Kind == "steer"
				if !steer {
					if !waitTurnPermit(procCtx) {
						return
					}
					// Attribute this process's output to this turn. Set BEFORE the dedup
					// early-return so a lease re-delivery (turn still running) still tags
					// the resumed/replayed output with the correct turn.
					setTurn(resp.TurnID)
				}
				// The inbox lease can re-deliver a turn still running (turn > lease).
				// Dedup by turnId so we never double-feed claude or desync `pending`.
				if !inbox.markInflight(resp.TurnID) {
					continue
				}
				// A message is not delivered to an engine whose connection to Anthropic is in a
				// region Anthropic does not offer Claude in (claude_region.go): nothing is written
				// for it, its turn is refused, and that report stops this engine. A steer is not
				// asked: it joins a turn that is already running, which only a confirmed flip stops.
				if !steer {
					if refusal := claudeRegionRefusal(procCtx, job); refusal != "" {
						logln("not delivering a message to", job.SessionID+":", refusal)
						emit(evError, map[string]interface{}{"message": refusal})
						refuseRegionTurn(resp.TurnID, refusal, job, completeTurn)
						setTurn("")
						inbox.clearInflight(resp.TurnID)
						continue
					}
				}
				// A steer only means anything while a turn is actually in progress. The
				// server decides that from the lease, and this is the same question asked of
				// the process itself: writing into an idle engine would open a turn nobody
				// asked for, whose `result` no queued turn is waiting to answer.
				activeOrbitMu.Lock()
				preflightCause := error(nil)
				if steer {
					preflightCause = steerTargetCause(resp)
				}
				activeOrbitMu.Unlock()
				if preflightCause != nil {
					if resp.SteerRequeue {
						// Both preflight causes are proof of non-delivery: there is no turn to
						// join, or the one this message named is over. Nothing has read it, so
						// it is not a failure to report — it is a message that turned out to be
						// an ordinary one, and the control plane will run it as such.
						logln("re-filing a steer for", job.SessionID, "as an ordinary message —",
							preflightCause.Error())
						requeueSteer(resp)
						continue
					}
					logln("dropping a steer for", job.SessionID, "— no turn is running on", rt.String())
					// A refused steer is the one refusal that has to enter the transcript. A
					// refused message fails its session, which is loud; a steer settles only
					// itself, so with no event at all the sender is left watching their own
					// optimistic bubble wait for something that is never coming. It goes in
					// as the failure it is — never as a message that looks sent.
					refuseSteer(resp, preflightCause, true)
					continue
				}
				// Opened here, where the turn is first taken on, so the interval spent
				// assembling it below (every attachment is fetched over the network) is
				// `pending` — pulled, promised nothing.
				delivery := newMessageDelivery(resp.TurnID, steer)
				delivery.targetTurnID = resp.TargetTurnID
				delivery.requeueable = resp.SteerRequeue
				if steer {
					// Named by its own turn on the way in (userTurnFrame), so its echo answers it
					// and a withdrawal can find it in the CLI's queue (claude_withdraw.go).
					delivery.uuid = resp.TurnID
				}
				// Build the claude user message by dispatching each attachment on its MIME
				// type: images are inlined as base64 image blocks; PDFs are inlined as base64
				// document blocks only for endpoints that accept them (Anthropic/Bedrock/Vertex)
				// and otherwise written to the session's uploads dir alongside every other file
				// type (outside the worktree so uploads aren't auto-committed or merged). The
				// runner fetches each blob (runner-scoped); a fetch/write failure drops just that
				// one so the turn still goes through rather than stalling. attRefs (id+mime+name)
				// ride on the `user` event so the web can render the attachments after a reload.
				attRes := buildClaudeAttachmentContent(job.SessionID, resp.Attachments, claudeSupportsBase64PDF(job.Agent.Env), func(attID string) ([]byte, error) {
					return t.fetchAttachment(procCtx, job.SessionID, attID)
				})
				content := attRes.Content
				attRefs := attRes.AttRefs
				// Prepend any buffered `!`-shell output as context - claude sees the
				// command+output with this message (CLI `!` semantics), no turn spent on it.
				// The CLI runs a slash command only when the text starts with it: nothing goes in front of a
				// runnable headless command/skill, and what would have (shell output, the reset note, a
				// reply-file correction) waits for the next message. Prose that merely opens with `/name`
				// (`/help got a reply…`, `/login page error`) is not a runnable command: it takes its notes as
				// usual and gets one leading space when byte 0 would still be `/` so Claude's TUI command table
				// hands it to the model instead of rejecting it as `unavailable_headless`.
				slashCommand := sessionSlash.isRunnableCommand(resp.Content, execDir, scratchDir)
				feedText := resp.Content
				if len(pendingShellCtx) > 0 && !slashCommand {
					feedText = strings.Join(pendingShellCtx, "\n") + "\n\n" + resp.Content
					// NOT cleared here: a message the runtime refuses below is never fed, and
					// the shell output it was carrying still belongs to whatever is fed next.
				}
				// A conversation compacted or resumed since the last message: this one says so first. Like the
				// shell output, the flag is cleared only once the message is accepted below.
				carriesReset := !steer && !slashCommand && contextReset.Load()
				feedText = withContextResetNote(feedText, carriesReset, job.insideRecordedWork())
				if !steer && !slashCommand {
					feedText = withReplyFileCorrection(feedText, replyFilesOf(job.SessionID).takeCorrection())
				}
				// Tell claude where the written-to-disk uploads landed (absolute paths outside
				// the worktree), so it reads them with its tools instead of expecting inline
				// content it never received.
				if note := claudeUploadNote(attRes.WrittenPaths, attRes.WrittenPDFs, attRes.WrittenLargePDFs); note != "" {
					feedText = prependPromptNote(note, feedText)
				}
				if note := attachmentFailurePromptNote(attRes.Failed); note != "" {
					feedText = prependPromptNote(note, feedText)
					emitAttachmentFailureNotice(emit, attRes.Failed)
				}
				if !slashCommand && isClaudeSlashCommand(feedText) {
					feedText = " " + feedText
				}
				// Keep the text block unless this is an inline-attachment-only turn with
				// nothing to feed.
				if feedText != "" || len(content) == 0 {
					content = append(content, map[string]interface{}{"type": "text", "text": feedText})
				}
				userEv := map[string]interface{}{"text": resp.Content}
				if len(attRefs) > 0 {
					userEv["attachments"] = attRefs
				}
				// Take a place in the write queue BEFORE anything records the message as
				// sent. A turn the runtime refuses — a CLI that stopped reading stdin, an
				// `end` that closed the queue, a process already gone — leaves no user
				// bubble, no entry in the ack queue and no unanswered turn: it is reported
				// as the failure it is, and the poller keeps polling so `interrupt` and
				// `end` still land on a session whose CLI is wedged.
				slot, err := rt.reserve()
				if err != nil {
					logln("feeding a turn to", rt.String(), "failed for", job.SessionID+":", err)
					deliveries.fail(delivery)
					reportDelivery(resp.TurnID, deliveryFailed, err.Error(), true)
					if steer {
						settleSteerTurn(resp.TurnID, err, job, completeTurn)
					} else {
						failUndeliveredTurn(resp.TurnID, err, job, completeTurn)
						setTurn("")
					}
					inbox.clearInflight(resp.TurnID)
					continue
				}
				// Linearize the last target check with result handling. If A ends while the
				// attachment fetch/reservation above is in progress, its result takes this lock
				// first and this frame is abandoned without ever entering stdin. If commit wins,
				// the result sees the ledger entry and fences the generation unless replay ACK won.
				activeOrbitMu.Lock()
				finalCause := error(nil)
				if steer {
					finalCause = steerTargetCause(resp)
				}
				if finalCause != nil {
					activeOrbitMu.Unlock()
					slot.abandon()
					deliveries.fail(delivery)
					refuseSteer(resp, finalCause, true)
					continue
				}
				if !steer {
					activeOrbitTurnID = resp.TurnID
				}
				// Accepted: from here the frame WILL be offered to the CLI, in this order,
				// so everything that answers for it can be put in place before it can be
				// answered.
				deliveries.accept(delivery, slot.receipt)
				if !slashCommand {
					pendingShellCtx = nil // this message carries it now
				}
				if carriesReset {
					contextReset.Store(false)
				}
				userEv["delivery"] = string(deliveryEnqueued)
				if steer {
					// Which kind this message was filed as, on the one event that survives a
					// reload. A steer is answered by the turn it joined rather than by one of
					// its own, so how far it got IS its whole visible outcome — a client that
					// cannot tell it from an ordinary message has nothing to show for it, and
					// would show the same silence for a steer still on its way and one that
					// never landed.
					userEv["steer"] = true
					// And whether it can still be taken back while it waits to be read: only this
					// process knows which CLI it is writing to (claude_withdraw.go). A client offers
					// the way out on this word alone, and only until the message is read.
					if steerWithdrawable(rt.announcedVersion()) {
						userEv["withdrawable"] = true
					}
				}
				// Filed against its own turn either way. For a message that is the turn the
				// cursor already names; for a steer it is the only event of its turn, and
				// naming it explicitly is what keeps the steered turn's stream out of it.
				emitFor(resp.TurnID, evUser, userEv)
				if !steer {
					// `pending` is what a `result` pops to ack a turn. A steer produces no
					// result of its own — it is answered by the result of the turn it joined
					// — so putting it here would ack the wrong turn.
					select {
					case pending <- resp.TurnID:
					case <-procCtx.Done():
						slot.abandon()
						if activeOrbitTurnID == resp.TurnID {
							activeOrbitTurnID = ""
						}
						activeOrbitMu.Unlock()
						return
					}
				}
				frame := userFrame(job.SessionUUID, content)
				if steer {
					frame = userTurnFrame(job.SessionUUID, delivery.uuid, content)
				}
				receipt := slot.commit(frame)
				if !steer {
					rt.beginTurn() // a steer joins a turn that is already waiting
				}
				activeOrbitMu.Unlock()
				// The writer answers on its own schedule — a frame behind a CLI that
				// stopped reading stdin is accepted now and written whenever the tool
				// finishes — so watch the receipt off to the side rather than making the
				// poller wait on the pipe it exists not to wait on.
				go func(d *messageDelivery, turnID string, steer bool) {
					switch err := receipt.wait(procCtx); {
					case err == nil:
						if deliveries.markWritten(d) {
							fileWritten(turnID, func() { reportDelivery(turnID, deliveryWritten, "", false) })
						}
					case procCtx.Err() != nil:
						// The process is going away; its teardown accounts for what it
						// still owed (see settleUndeliveredMessages).
					default:
						if deliveries.fail(d) {
							reportDelivery(turnID, deliveryFailed, err.Error(), true)
							if steer {
								settleSteerTurn(turnID, err, job, completeTurn)
							} else {
								failUndeliveredTurn(turnID, err, job, completeTurn)
							}
						}
					}
				}(delivery, resp.TurnID, steer)
				// The opening request is on its way: the same engine names the session, once, when
				// the control plane asked it to. Queued behind the user frame on the one writer, and
				// answered beside the turn rather than after it.
				if firstSpawn && !steer && !namingAsked && job.Naming != nil {
					namingAsked = true
					go askClaudeSessionTitle(procCtx, t, rt, job)
				}
			case "shell":
				if !waitTurnPermit(procCtx) {
					return
				}
				// `!`-prefixed shell command: run it on the runner (no claude), echo the
				// output, and buffer it for the next message's context. Dedup on turnId so
				// a lease re-delivery can't re-run side effects.
				if !inbox.markInflight(resp.TurnID) {
					continue
				}
				setTurn(resp.TurnID)
				if shCmd, isBg := shellTurnBackgroundCommand(resp); isBg {
					// `!cmd &`: launch detached and finish the turn now — the process keeps
					// running, surfaced in the Background-processes tray (output + completion),
					// not buffered into the next message's context.
					runShellTurnBackground(bg, execDir, scratchDir, shCmd, resp.TurnID, emit, job.Agent.Env)
					if err := completeTurn(TurnCompleteRequest{
						TurnID: resp.TurnID, Status: stSucceeded,
						Result: "started in background", Subtype: "shell",
						RuntimeSessionID: currentRuntimeSessionID(job),
						BranchSha:        effectiveBranchSha(job.WT), BranchCommits: branchCommits(job.WT),
					}); err != nil {
						logln("shell turn-complete failed for", job.SessionID+":", err)
					}
				} else {
					// In flight for the shutdown drain until its result is sent (watchShutdownDrain).
					shellsInFlight.Add(1)
					// Off this goroutine, which goes on reading the inbox meanwhile: an interrupt stops the
					// command (shell_turn_stop.go). Whatever else is read waits for this turn to settle.
					var req TurnCompleteRequest
					var shellErr error
					inbox.readWhile(pollCtx, func() {
						req, shellErr = runSynchronousShellTurn(procCtx, t, job, execDir, resp, emit, inbox)
					})
					if shellErr != nil {
						logln("executable shell start failed for", job.SessionID+":", shellErr)
						req = TurnCompleteRequest{TurnID: resp.TurnID, Status: stFailed, Result: shellErr.Error(), Subtype: "shell"}
					}
					if req.ShellOutput != nil {
						pendingShellCtx = append(pendingShellCtx,
							fmt.Sprintf("<bash-input>%s</bash-input>\n<bash-stdout>%s</bash-stdout>", resp.Content, *req.ShellOutput))
					}
					req.RuntimeSessionID = currentRuntimeSessionID(job)
					req.BranchSha = effectiveBranchSha(job.WT)
					if err := completeTurn(req); err != nil {
						logln("shell turn-complete failed for", job.SessionID+":", err)
					}
					shellsInFlight.Add(-1)
				}
				inbox.clearInflight(resp.TurnID)
				setTurn("")
			case "interrupt":
				// Stopping a turn is a request with an answer, not a shout into the pipe:
				// the CLI is asked over the control protocol and has to confirm, and the
				// process — with its conversation, its stdin and its place in the session —
				// is left standing either way. Ending the session is the separate operation
				// that takes the process away (`end`, below), and the drain's own interrupt
				// marker names its reason, so the three are told apart in the transcript.
				//
				// Asked unconditionally, without first checking whether a turn of OURS is in
				// flight. The engine also runs turns nobody sent it — a background task
				// reporting in, a scheduled wake-up — and those are exactly the ones somebody
				// reaches for stop over. Gating on the runtime's own phase would leave those
				// unstoppable, with the button doing nothing and saying nothing.
				//
				// Queued on the poller's own goroutine, so the request keeps its place in
				// the order the session intended; waited on off to the side, because this
				// same goroutine is how `end` and the next interrupt arrive.
				//
				// The one exception to "no kill on this path": a turn that ASKS for the
				// session's background work to end with it (RunInterruptRequest.
				// stopBackgroundWork — the composer's Stop). Honoured first and on its own,
				// because it is the runner's own instruction and does not depend on the
				// engine answering: an engine wedged enough that its interrupt never comes
				// back is exactly the one somebody presses Stop over, and the jobs the runner
				// hosts are its own to end. A turn without the flag leaves this untouched and
				// is the interrupt this arm has always been.
				stopBackgroundWorkForTurn(bg, resp)
				// A Stop that ended a `!` shell command has stopped what it was pressed over, and that turn
				// carries its marker (shell_turn_stop.go). The engine is still asked when it is in a turn of
				// its own; an idle one is not, whose answer would only write a second marker.
				if inbox.stoppedShellTurn(resp) && rt.currentPhase() != phaseWaiting && !engineOwnTurn.Load() {
					continue
				}
				// A stop asked again before the engine has answered the last one is that same stop:
				// a person pressing again because the first is slow, the engine stopping a tool
				// before it answers. Asking again would only put a second "⊘ interrupted" in the
				// transcript once the engine got round to both, so it rides the request already out,
				// whose answer, or failure, is reported once. Asked again only after that answer, so
				// a turn the engine starts later is never left unstoppable.
				if !interruptAsked.CompareAndSwap(false, true) {
					logln("interrupt", resp.TurnID, "for", job.SessionID, "joins the one the engine has not answered yet")
					continue
				}
				// Listed before the CLI is asked: its answer closes the calls the stop cuts, and on
				// Windows it ends the process the rest of a command's tree is found by.
				cut := listTurnCommands(cmd, shellCalls.openSince())
				w, err := rt.requestControl(ctrlInterrupt)
				if err != nil {
					interruptAsked.Store(false)
					logln("interrupting", rt.String(), "failed for", job.SessionID+":", err)
					emit(evError, map[string]interface{}{"message": interruptFailureMessage(err)})
					continue
				}
				go func(w *controlWaiter) {
					err := rt.awaitControl(procCtx, w, claudeInterruptTimeout)
					interruptAsked.Store(false)
					switch {
					case err == nil:
						// The CLI ends a stopped command itself, except where Windows refuses it the
						// means: there the runner ends the commands this stop cut.
						if n := cut.end(); n > 0 {
							logln("claude:", job.SessionID, "— ended", n, "process tree(s) the stopped turn left running")
						}
						// The marker goes up only now. Emitting it on the way out would say
						// the turn was stopped before anything had agreed to stop it — which
						// is precisely the claim an unconfirmed interrupt cannot make.
						emit(evInterrupt, map[string]interface{}{"requestId": w.id})
					case w.resp.Subtype == ctrlError:
						// An explicit refusal is a completed protocol answer, even if the CLI
						// writes its result and exits immediately afterwards. Process teardown
						// may cancel procCtx before this goroutine is scheduled; it must not erase
						// an answer the person needs to know their stop did not take.
						logln("interrupt", w.id, "for", job.SessionID, "failed:", err)
						emit(evError, map[string]interface{}{"message": interruptFailureMessage(err)})
					case procCtx.Err() != nil:
						// The process is going away; its teardown owns that account.
						logln("interrupt", w.id, "for", job.SessionID, "abandoned:", err)
					default:
						logln("interrupt", w.id, "for", job.SessionID, "failed:", err)
						emit(evError, map[string]interface{}{"message": interruptFailureMessage(err)})
					}
				}(w)
			case "withdraw":
				// A person taking back a steer the engine has not read yet (claude_withdraw.go).
				// Waited on off to the side, like an interrupt, because this goroutine is how the
				// next interrupt and `end` arrive. The answer goes back on the withdraw turn, which
				// the person who asked is waiting on.
				target, err := withdrawTarget(resp.Content)
				if err != nil {
					logln("unreadable withdraw request for", job.SessionID+":", err)
					settleWithdrawTurn(resp.TurnID, withdrawFailed, err.Error(), job, completeTurn)
					continue
				}
				go func(withdrawTurnID, target string) {
					outcome, reason := withdrawSteer(procCtx, rt, deliveries, target)
					if outcome == withdrawWithdrawn {
						// Said on the session's own stream as well, so every client showing the
						// bubble takes it down — not only the one that asked, which hears the
						// outcome from the completion below.
						reportDelivery(target, deliveryWithdrawn, "", false)
					}
					logln("withdraw of", target, "for", job.SessionID+":", outcome, reason)
					settleWithdrawTurn(withdrawTurnID, outcome, reason, job, completeTurn)
				}(resp.TurnID, target)
			case "setconfig":
				// Model / permission mode / reasoning effort changed, on a session whose engine
				// is up. None of the three is built into that process the way the provider
				// environment is: a resident CLI can be TOLD about them, over the same control
				// channel it already services for interrupts. So the change lands in the
				// conversation that is already going — mid-turn included, which is the whole
				// reason this is a kind of its own — and `reload` below keeps the half that
				// really does need another process.
				//
				// Answered on this goroutine, unlike the interrupt above, because the answer
				// decides whether this process survives: a refusal ends in procCancel, and that
				// decision belongs where the poller can simply stop. The cost is that an `end` or
				// `interrupt` queued behind it waits out the deadline — only ever reached by a CLI
				// that has stopped servicing control at all, which would have left the interrupt
				// unanswered too.
				// The mode is judged against the one the engine said it runs in, too: a process spawned in Auto
				// that settled lower still reads `auto` in job.Agent, and the Auto the control plane hands has to
				// reach it as a frame (setConfigFramesFor, claude_mode_correction.go).
				frames, err := setConfigFramesFor(resp.Content, job.Agent, modeFix.engineMode())
				if err != nil {
					// The control plane builds this payload with JSON.stringify, so an unreadable
					// one is version skew rather than anything a person did. Nothing to apply, and
					// nothing a re-spawn would apply either — the flags it would come back with are
					// the ones already running.
					logln("unreadable setconfig payload for", job.SessionID+":", err)
					settleSetConfigTurn(resp.TurnID, "unreadable payload: "+err.Error(), job, completeTurn)
					continue
				}
				for _, f := range frames {
					if f.subtype == ctrlSetPermissionMode {
						// The mode the session's config now names (the owner's pick, or a change Orbit made)
						// is about to reach the engine, and no correction may overtake it
						// (claude_mode_correction.go).
						modeFix.supersede()
					}
				}
				var refused error
				for _, f := range frames {
					// Asked before the frame is built, and only of the one frame whose effect
					// cannot be read back: an effort this CLI would answer `success` to and
					// ignore is not sent at all, it is degraded to the re-spawn below, which
					// applies it the way it has always been applied.
					err := f.unsupportedBy(rt.announcedVersion())
					if err == nil {
						var w *controlWaiter
						if w, err = rt.requestControlWith(f.subtype, f.payload); err == nil {
							err = rt.awaitControl(procCtx, w, claudeSetConfigTimeout)
						}
					}
					if err != nil {
						refused = fmt.Errorf("%s: %w", f.what, err)
						break
					}
				}
				// Written whichever way it went. These values are what the session's config now
				// IS, and the next process built for it — by the fallback just below, by a crash,
				// by a later effort change — has to be built with them. A runner that skipped this
				// would come back up on the model the user stopped using, with the control plane
				// showing the one they chose.
				for _, f := range frames {
					f.apply(&job.Agent)
				}
				job.notePermissionMode(job.Agent.PermissionMode)
				if refused == nil {
					for _, f := range frames {
						if f.subtype == ctrlSetPermissionMode {
							modeFix.took(job.Agent.PermissionMode)
						}
					}
					// In place: no procCancel, no reloadRequested, and so no `resumed` marker
					// either. Nothing was resumed, and a transcript that says otherwise teaches
					// people to read a restart into every setting they change.
					logln("interactive run", job.SessionID, "— setconfig:", setConfigApplied(frames))
					settleSetConfigTurn(resp.TurnID, setConfigApplied(frames), job, completeTurn)
					continue
				}
				settleSetConfigTurn(resp.TurnID, "fell back to a re-spawn: "+refused.Error(), job, completeTurn)
				if procCtx.Err() != nil {
					// The process is going away underneath the request; its teardown owns what
					// happens next, and there is no re-spawn here to promise anybody.
					logln("setconfig for", job.SessionID, "abandoned:", refused)
					return
				}
				// The engine said no, or said nothing. Fall back to the path this kind exists to
				// avoid — the re-spawn below — and say so where a person can see it: a control
				// frame that was refused and then quietly covered up by a restart looks, from the
				// outside, exactly like the feature working.
				logln("setconfig for", job.SessionID, "fell back to a re-spawn:", refused)
				emit(evSystem, map[string]interface{}{
					"notice":     setConfigDegradedNotice(refused),
					"noticeKind": "setconfig-degraded",
				})
				reloadRequested.Store(true)
				procCancel() // kill claude; the main loop returns reload=true to re-spawn
				return
			case "reload":
				// Model / permission-mode / effort / fast mode / provider changed, and this
				// session gets the change by being rebuilt. --model, --permission-mode and
				// --effort are spawn flags, so we apply the new values to job.Agent and tear
				// claude down; the outer loop re-spawns with --resume + the new flags (full
				// context preserved). Only the changed fields are carried, so an untouched field
				// keeps its running value. Effort is a *string so present-but-empty can clear it
				// back to the model default (drop --effort) — "" that model/mode can't.
				// A provider switch arrives as a new environment, applied the same way:
				// the process it belongs to is the one this re-spawn creates.
				//
				// Fast mode is a *bool for the same reason effort is a *string — absent means
				// "not stated" — and it is here rather than in `setconfig` because it is not a
				// flag at all: it is a key in the settings file the spawn writes, read once when
				// the process starts (writeClaudeSettings). A claude session changing it
				// therefore needs the re-spawn that model, mode and effort no longer do.
				//
				// Still the only path for the runtimes with no control channel (codex, kimi and
				// opencode reload for every field), and for a provider switch, which really does
				// need a different process. What no longer arrives here on its own is a claude
				// session's model, mode or effort: those are `setconfig` above.
				var cfg struct {
					Model          string  `json:"model"`
					PermissionMode string  `json:"permissionMode"`
					Effort         *string `json:"effort"`
					FastMode       *bool   `json:"fastMode"`
				}
				if json.Unmarshal([]byte(resp.Content), &cfg) == nil {
					if cfg.Model != "" {
						job.Agent.Model = cfg.Model
					}
					if cfg.PermissionMode != "" {
						job.Agent.PermissionMode = cfg.PermissionMode
						job.notePermissionMode(cfg.PermissionMode)
					}
					if cfg.Effort != nil {
						job.Agent.Effort = *cfg.Effort
					}
					if cfg.FastMode != nil {
						job.Agent.FastMode = *cfg.FastMode
					}
				}
				applyProviderEnv(job, resp)
				reloadRequested.Store(true)
				procCancel() // kill claude; the main loop returns reload=true to re-spawn
				return
			case "diff":
				// On-demand live-diff refresh: the web opened a file's diff and the stored
				// snapshot may lag the current worktree (the heartbeat refreshes the file list
				// but not the patch text). Recompute the full live diff and push it back so the
				// drawer shows the real diff within a second or two. Read-only (throwaway temp
				// index, like the heartbeat's liveDiffStat), so it's safe even mid-turn; no
				// claude involvement and no turn consumed. Acked server-side on delivery, so
				// there's no redelivery to dedup against.
				pushLiveDiff(t, job)
			case "end":
				endSession()
				return
			default:
				// A kind this binary has never heard of. The control plane is deployed ahead of
				// the runners on purpose, so a newer one WILL hand this fleet instructions some
				// of its members do not know — and with no arm here, that was silent on every
				// side at once: nothing in the log, nothing in the transcript, and a turn this
				// runner never answered. Whatever the person did — changed a model, changed a
				// permission mode — simply did not happen, with no sign anywhere that it hadn't.
				//
				// So it is reported, and settled as a failure of THIS turn — see
				// subtypeUnknownKind for why it must not be a failure of the session. Settling it
				// is belt and braces rather than the point: today's control plane acks a control
				// turn as it delivers it, so this completion is normally an idempotent no-op
				// there. The runner is still the only side that knows the instruction was not
				// carried out, and leaving a turn it was handed unanswered is not an option.
				logln(fmt.Sprintf("interactive run %s — ignoring an inbox turn of unknown kind %q; this runner is older than the control plane that sent it", job.SessionID, resp.Kind))
				if err := completeTurn(TurnCompleteRequest{
					TurnID:           resp.TurnID,
					Status:           stFailed,
					Result:           fmt.Sprintf("this runner does not understand turns of kind %q; upgrade the runner", resp.Kind),
					Subtype:          subtypeUnknownKind,
					RuntimeSessionID: currentRuntimeSessionID(job),
					BranchSha:        effectiveBranchSha(job.WT), BranchCommits: branchCommits(job.WT),
				}); err != nil {
					logln("unknown-kind turn-complete failed for", job.SessionID+":", err)
				}
			}
		}
	}()

	go watchShutdownDrain(procCtx, shutdownCtx, pending, &shellsInFlight, shutdownDrainTimeout,
		pollCancel, procCancel, emit, job.SessionID)

	// Stdout reader (this goroutine): normalize messages; on each per-turn `result`
	// ack the oldest fed message turn via /turn-complete.
	sc := bufio.NewScanner(stdout)
	sc.Buffer(make([]byte, 0, min(1024*1024, claudeStdoutMaxTokenSize)), claudeStdoutMaxTokenSize)
	// Text of the most recent assistant message this turn — a Claude API error (e.g.
	// content filtering) shows up here while the trailing `result` still says success,
	// so we use it to fail the turn below. Reset once the turn's `result` is handled.
	var lastAssistantText string
	// What the turn put out before its result, for the admission of a failed one (claudeTurnOutput).
	var turnOutput claudeTurnOutput
	// Running context-window occupancy: the latest top-level assistant message's total
	// tokens (input + cache + output). Carried into each turn_end event so the clients'
	// context gauge updates live and, via event replay, on session reopen. Persists
	// across turns within this process — the latest value is always the current context.
	// A long turn is many minutes from its turn_end, so ctxPing also reports it mid-turn.
	var contextTokens int
	var ctxPing contextPinger
	// The turn the latest `result` answered, which a prompt_suggestion arriving after it is filed
	// against. Empty when that result failed or closed a turn the engine started on its own.
	var lastAnsweredTurnID string
	// What this process's engine says about Orbit's tools, sent when it changes (agent_tools_report.go).
	var agentTools agentToolsReporter
	// Whether a compaction boundary has gone by since the last result: what tells a `/compact`
	// turn's result from the resume carrier it otherwise looks exactly like.
	var compactedThisTurn bool
	targetFenceTripped := false
scanLoop:
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if line == "" {
			continue
		}
		var msg map[string]interface{}
		if json.Unmarshal([]byte(line), &msg) != nil {
			continue
		}
		sawOutput.Store(true)
		// A control_response is the answer to something Orbit asked, not part of the
		// conversation: route it to the request waiting for it and read the next line. An
		// id no request here is waiting for is dropped — a straggler from a process that
		// is already gone, or a second answer to a request that has already been settled
		// (claude_control.go).
		if resp, ok := parseControlResponse(msg); ok {
			if !rt.resolveControl(resp) {
				logln("dropping an unmatched control_response", resp.RequestID,
					fmt.Sprintf("(generation %d)", controlIDGeneration(resp.RequestID)),
					"for", job.SessionID, "on", rt.String())
			}
			continue
		}
		// The engine's guess at the person's next message (claude_prompt_suggestion.go). It belongs
		// to the turn that just ended, and only while nothing newer has been handed to the engine: a
		// message already on its way has answered what the suggestion was guessing at.
		if msg["type"] == claudePromptSuggestionFrame {
			activeOrbitMu.Lock()
			busy := activeOrbitTurnID != "" || len(pending) > 0
			activeOrbitMu.Unlock()
			if p := promptSuggestionPayload(msg); p != nil && lastAnsweredTurnID != "" && !busy {
				emitFor(lastAnsweredTurnID, evPromptSuggestion, p)
			}
			continue
		}
		handleMessage(msg, func(eventType string, payload map[string]interface{}) {
			shellCalls.observe(eventType, payload)
			emit(eventType, payload)
		}, bg)
		claudeNoteEngineMode(job, msg)
		if msg["type"] == "system" && msg["subtype"] == "compact_boundary" && msg["parent_tool_use_id"] == nil {
			contextReset.Store(true)
		}
		// The init handshake is where the CLI names its own version, and it is the only place
		// it does. One control frame has to know it — apply_flag_settings answers `success`
		// whether or not it acted, so the version is all there is to gate on (claude_setconfig.go)
		// — and it is recorded on the runtime rather than the session because it describes THIS
		// process: an engine that self-updates underneath a live session does not change it.
		if msg["type"] == "system" && msg["subtype"] == "init" {
			version, _ := msg["claude_code_version"].(string)
			rt.noteAnnouncedVersion(version)
			sessionSlash.noteInit(msg)
		}
		// The init frame also names the MCP servers it started, the tools and skills it has and its mode: the
		// session's Agent Tools report, in the engine's own words, restated with the mode each status frame
		// names. Then the first turn's mode is judged against the Auto the process may have been spawned with
		// (claude_mode_correction.go). A subagent's frames are not the session's.
		if p := claudeEngineModeFrame(job, rt, msg, &agentTools, modeFix, emit); p != nil {
			go modeFix.report(procCtx, rt, p, emit, job.SessionID)
		}
		if msg["type"] == "system" && msg["subtype"] == "compact_boundary" {
			compactedThisTurn = true
		}
		// --replay-user-messages: the CLI echoes back each user turn it reads, which is the
		// only signal that a message became part of the conversation rather than just bytes
		// in a pipe. Replays arrive in the order the frames were read, so the oldest
		// unacknowledged message is the one this answers — unless the echo carries back the
		// uuid a steer's frame was named by, which answers that steer (deliveryLedger).
		if isReplayedUserTurn(msg) {
			if d, ok := deliveries.acknowledgeEcho(echoUUID(msg)); ok {
				reportDelivery(d.turnID, deliveryAcknowledged, "", false)
				if d.steer {
					// The echo is a steer's only answer: it has no `result` of its own, so
					// this is the moment its turn is settled. The turn it joined carries on.
					settleSteerTurn(d.turnID, nil, job, completeTurn)
				}
			}
		}
		if msg["type"] == "assistant" {
			if len(pending) == 0 {
				engineOwnTurn.Store(true)
			}
			turnOutput.observe(msg)
			if txt := assistantText(msg); txt != "" {
				lastAssistantText = txt
			}
			if ct := contextTokensFromAssistant(msg); ct > 0 {
				contextTokens = ct
				ctxPing.ping(emit, ct, job)
			}
		}
		if msg["type"] == "result" {
			engineOwnTurn.Store(false)
			r := resultFrom(msg, procCtx)
			// Recorded before the carrier check below: the id claude runs the conversation
			// under is session-level, and a resume can report it on a result that belongs to
			// no turn of ours. Under its lock, because the poller and a withdrawal read it on
			// their own goroutines.
			if r.ClaudeSessionID != "" {
				setRuntimeSessionID(job, r.ClaudeSessionID)
				writeSessionMeta(scratchDir, job, execDir)
			}
			// Claude's own synthetic resume turn (see isResumeCarrierResult) ends here too.
			// Nothing was asked and nothing was produced, so publish no turn_end — the clients
			// read one as "the turn is over" and would paint the session idle in the middle of
			// the reply the user is waiting for — and leave `pending` untouched: the message
			// that was fed is still unanswered, and the result of the work it actually starts
			// is what acks it.
			compacted := compactedThisTurn
			compactedThisTurn = false
			if isResumeCarrierResult(r, lastAssistantText, compacted) {
				continue
			}
			var turnID string
			select {
			case turnID = <-pending:
			default:
			}
			// The result answers this message even when its echo never came (a slash command
			// is not replayed as our frame). Settle it before anything below can end the
			// process, or teardown reports an answered message as undelivered.
			if d, ok := deliveries.acknowledgeAnswered(turnID); ok {
				reportDelivery(d.turnID, deliveryAcknowledged, "", false)
			}
			// A target result and a target-bearing frame commit share activeOrbitMu. If the
			// frame committed but its replay ACK has not been observed, Claude may still have
			// it in stdin after emitting this result. Kill this generation before any B can be
			// fed; the durable failure belongs to the steer, while A's own result remains valid.
			activeOrbitMu.Lock()
			fenced := deliveries.failUnacknowledgedTarget(turnID)
			if activeOrbitTurnID == turnID {
				activeOrbitTurnID = ""
			}
			if len(fenced) > 0 {
				targetFenceTripped = true
				rt.markTerminal()
				procCancel()
			} else {
				// A normal turn boundary, not an exit: the process stays up with stdin open,
				// which lets the next message reuse it instead of spawning again.
				rt.endTurn()
			}
			activeOrbitMu.Unlock()
			turnStatus := stSucceeded
			if r.Subtype == "error_during_execution" {
				turnStatus = stInterrupted
			} else if r.Status == stFailed {
				turnStatus = stFailed
			}
			for _, d := range fenced {
				if turnStatus == stInterrupted {
					// Somebody stopped the turn this message was waiting to be read in. Stopping means
					// stop: handed back to the queue, it would run as a turn of its own straight after
					// the Stop, so it is reported undelivered instead (owner, 2026-10-16). The words
					// are still theirs to send again.
					reportDelivery(d.turnID, deliveryFailed, errCurrentWorkTargetInterrupted.Error(), true)
					settleSteerTurn(d.turnID, errCurrentWorkTargetInterrupted, job, completeTurn)
					continue
				}
				if d.requeueable {
					// The generation that could have read this frame is being killed above, so
					// "unacknowledged at this boundary" is proof it never became part of the
					// conversation — the same proof that used to justify calling it failed. It
					// goes back to the queue and runs as its own turn instead.
					//
					// Said out loud, unlike the preflight re-file: this message's bubble is
					// already open (it was accepted, and its bytes may have been written), so
					// leaving it on "Delivering…" until the re-delivery lands would be the one
					// thing every state in this vocabulary exists to prevent.
					reportDelivery(d.turnID, deliveryRequeued, "", false)
					requeueSteerTurn(d.turnID, job, completeTurn)
					continue
				}
				reportDelivery(d.turnID, deliveryFailed, errCurrentWorkTargetEnded.Error(), false)
				settleSteerTurn(d.turnID, errCurrentWorkTargetEnded, job, completeTurn)
			}
			// A Claude API error — or an expired sign-in — returns as assistant text + a
			// "success" result with no is_error, so it slips past resultFrom. Treat the turn
			// as failed so the control plane surfaces it (and reclaims a task session)
			// instead of parking the session as if the turn succeeded. A failure of the
			// connection to the API — Cloudflare's block page, a dropped socket — is neither
			// an API error nor a sign-in failure and is named separately: it is still a dead
			// turn (control plane arms the retry from it).
			if turnStatus == stSucceeded &&
				(isAPIError(r.Result) || isAPIError(lastAssistantText) ||
					isAuthError(r.Result) || isAuthError(lastAssistantText) ||
					isConnectionFailure(r.Result) || isConnectionFailure(lastAssistantText) ||
					claudeTurnFailureOf(r.Result, lastAssistantText).Kind == failureCredentialRefused) {
				turnStatus = stFailed
			}
			// What a failed turn failed with, and whether the engine put anything out first (§5.2, §5.3).
			var turnFailure engineFailure
			var turnAdmitted *bool
			var turnError string
			if turnStatus == stFailed {
				turnFailure = claudeTurnFailureOf(r.Result, lastAssistantText)
				turnAdmitted = turnOutput.admission(r, firstNonEmpty(turnFailure.Said, strings.TrimSpace(r.Result), strings.TrimSpace(lastAssistantText)))
				turnError = claudeTurnError(turnFailure, r, lastAssistantText)
				if turnFailure.Text != "" && turnFailure.Text != turnFailure.Said {
					emit(evError, map[string]interface{}{"message": turnError})
				}
			}
			turnOutput = claudeTurnOutput{}
			lastAssistantText = ""
			// A failed turn's own card is what comes next, so nothing is suggested after it.
			lastAnsweredTurnID = ""
			if turnID != "" && turnStatus != stFailed {
				lastAnsweredTurnID = turnID
			}
			emit(evTurnEnd, withContextWindow(map[string]interface{}{
				"subtype":       r.Subtype,
				"numTurns":      r.NumTurns,
				"costUsd":       r.CostUsd,
				"contextTokens": contextTokens,
			}, job))
			if turnID != "" {
				// Live worktree state for the composer's status bar: what this turn left in
				// the worktree (uncommitted), so the diff updates each turn, not just at end.
				liveFiles, livePatches := liveDiff(job.WT)
				liveBaseSha := job.WT.baseSha()
				if err := completeTurn(TurnCompleteRequest{
					TurnID:           turnID,
					Status:           turnStatus,
					Result:           r.Result,
					Error:            turnError,
					Subtype:          r.Subtype,
					NumTurns:         r.NumTurns,
					CostUsd:          r.CostUsd,
					Usage:            r.Usage,
					ModelUsage:       r.ModelUsage,
					RunningTotals:    runningTotals,
					RuntimeSessionID: currentRuntimeSessionID(job),
					IsolationStatus:  job.IsolationStatus,
					ChangedFiles:     liveFiles,
					ChangedDiff:      livePatches,
					BaseSha:          liveBaseSha,
					WorktreeDirty:    worktreeIsDirty(job.WT),
					BranchSha:        effectiveBranchSha(job.WT), BranchCommits: branchCommits(job.WT),
					BranchMerged:   branchMergedInto(job.WT),
					WorktreeBranch: currentBranch(job.WT),
				}.withFailure(turnFailure, turnAdmitted)); err != nil {
					logln("turn-complete failed for", job.SessionID+":", err)
				}
				inbox.clearInflight(turnID)
				setTurn("") // turn acked; until the next message, events are session-level
			} else if job.WT != nil {
				// No message is waiting for this result, so a turn the engine ran on its own has
				// ended: a subagent handing back or a background task reporting in started it after
				// the delivered turn parked the session. It has no /turn-complete to carry what it
				// left in the worktree, and the heartbeat only scans turns holding a permit, so
				// this is the one report of that work. Nothing else moves the session's file list
				// past where the delivered turn left it.
				pushLiveDiff(t, job)
			}
			if len(fenced) > 0 {
				break scanLoop
			}
		}
	}
	if readErr := sc.Err(); readErr != nil {
		logln("claude stdout read failed for", job.SessionID, "on", rt.String()+":", readErr)
		emit(evError, errorEvent("claude stdout read failed: "+readErr.Error(), failureCodeEngineProtocol))
		procCancel()
		go io.Copy(io.Discard, stdout)
	}
	// stdout EOF: the CLI is on its way out. Reclaim the child (and anything it left
	// running) once the writer has finished with stdin.
	rt.markTerminal()
	_ = rt.wait()
	// A region stop still on its way lands before the account below, or not at all.
	endRegionStops()
	<-regionStopDone
	<-driveWatchDone
	regionStopMu.Lock()
	stoppedTurn, stoppedWith, forDrive := regionStoppedTurn, regionStoppedWith, stoppedForDrive
	regionStopMu.Unlock()
	// Account for the messages this process still owed before anything re-delivers them. The turn a region stop
	// took is answered by the stop, once, after its message is accounted for like any other.
	owed := completeTurn
	if stoppedTurn != "" {
		owed = func(req TurnCompleteRequest, providerContexts ...context.Context) error {
			if req.TurnID == stoppedTurn {
				return nil
			}
			return completeTurn(req, providerContexts...)
		}
	}
	settleUndeliveredMessages(deliveries, job, owed, reportDelivery)
	if stoppedWith != "" {
		// The sentence goes into the transcript as the refusals' does: a stopped turn has no card of its own.
		stoppedCode := ""
		if forDrive {
			stoppedCode = failureCodeWorkDirUnusable
		}
		emit(evError, errorEvent(stoppedWith, stoppedCode))
		if stoppedTurn != "" && forDrive {
			stopDriveTurn(stoppedTurn, job, completeTurn)
		} else if stoppedTurn != "" {
			stopRegionTurn(stoppedTurn, stoppedWith, job, completeTurn)
		}
	}
	// stderr is an event source too. Join it before the provider generation
	// returns, otherwise it can append after the supervisor's final flush.
	stderrWg.Wait()
	procCancel()
	<-pollDone

	// A drive stop ends the run by its failed turn's report, as the S7a refusal at an engine start does. One that took
	// no turn of Orbit's, only one the engine ran on its own, leaves the session as an engine that died does: cold, its
	// next message resuming in a fresh engine.
	if stoppedWith != "" && forDrive {
		return stFailed, stoppedTurn != "", false
	}
	if stoppedWith != "" {
		return sessionProcessRegionStopped, true, false
	}
	if ctx.Err() != nil {
		return stCancelled, true, false
	}
	if reloadRequested.Load() {
		return stCancelled, false, true // config changed -> respawn with the new flags
	}
	if targetFenceTripped {
		return sessionProcessCurrentWorkFenced, false, false
	}
	select {
	case <-endedCh:
		return stSucceeded, true, false // user ended the session
	default:
	}
	if shutdownCtx.Err() != nil {
		return stCancelled, true, false // graceful drain -> caller detaches without finalizing
	}
	// One startup refusal is not deterministic in its arguments: claude rejects
	// `--session-id X` when X already names a conversation, which happens when the server
	// asks for a first spawn on an id an earlier spawn already opened (a turn that never
	// settled leaves numTurns at 0 — see queue.buildSession). Failing here would wedge the
	// session for good, since every later message repeats the same refusal. The conversation
	// is exactly what we want, so respawn onto it with --resume.
	if firstSpawn && sessionIDTaken.Load() {
		logln(fmt.Sprintf("interactive run %s — session id already opened; resuming it instead", job.SessionID))
		return stFailed, false, false
	}
	// A clean exit with nothing on stdout is a startup refusal (bad flags, a resume
	// target that can't be rebuilt, running --dangerously-skip-permissions as root):
	// the same spawn with the same arguments refuses the same way, so respawning just
	// burns retries on a deterministic error. Fail the session instead.
	if cmd.ProcessState != nil && startupRefusal(cmd.ProcessState.ExitCode(), sawOutput.Load()) {
		return stFailed, true, false
	}
	return stFailed, false, false // unexpected exit -> respawn with --resume
}

// sessionIDInUse reports whether a stderr line is claude refusing to open the
// --session-id it was given because that id already has a conversation on this machine
// ("Error: Session ID <uuid> is already in use."). Only meaningful for a first spawn:
// a resume never passes --session-id.
func sessionIDInUse(line string) bool {
	return strings.Contains(line, "Session ID") && strings.Contains(line, "is already in use")
}

// startupRefusal reports whether a process exit was a startup refusal rather than a
// crash: the CLI exited on its own (exitCode >= 0 — ProcessState.ExitCode returns -1
// when a signal killed it) without ever producing a stream-json message on stdout, i.e.
// it died inside its own startup, where a respawn with the same arguments fails the
// same way.
func startupRefusal(exitCode int, sawOutput bool) bool {
	return !sawOutput && exitCode >= 0
}

// uploadFileName is the name a file from the server is written under: reduced to its base (no path traversal), and the
// attachment id when that leaves nothing usable.
func uploadFileName(name, id string) string {
	base := filepath.Base(strings.TrimSpace(name))
	if base == "." || base == ".." || base == string(filepath.Separator) || base == "" {
		return id
	}
	return base
}

// writeUpload saves a non-image/-PDF attachment into the session's uploads dir, which lives
// OUTSIDE the git worktree (see uploadsDir) so attachments are never swept into the session's
// auto-commit, surfaced in the live diff, or merged to main. Returns the ABSOLUTE path to hand
// to claude. The name is reduced to its base (no path traversal) and falls back to the
// attachment id when unusable.
func writeUpload(sessionID, name, id string, data []byte) (string, error) {
	return saveLocalFile(uploadsRootDir(), []string{decodeSessionID(sessionID)}, uploadFileName(name, id), func(w io.Writer) error {
		_, err := w.Write(data)
		return err
	})
}
