package main

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

// How long one upload of one reply file may take, and how many times a file is tried. Each file has
// its own window: a slow server used to spend a shared 20s budget on the first picture and leave
// every later file in the reply as a path no client can open. A second try is for a timeout or a
// dropped connection only; a server that answers no has answered.
var replyAttachmentUploadTimeout = 60 * time.Second

const replyAttachmentUploadAttempts = 2

// What an agent writes when it means "here is the thing I drew": a markdown link to the file it
// just wrote — `![卡在聊天区怎么出现](/root/.orbit/worktrees/<session>/docs/mocks/x.png)`. Those
// bytes are on this machine, behind a bearer-guarded API, so no client can fetch that path: web
// draws it as `.md-image-unavailable`, the native clients as a paperclip chip, and a tap on either
// can only do nothing. The reply has to carry an attachment instead.
//
// The codex engine has always done this at emit time (processAssistant → rewriteLocalMarkdownImages
// in codex_appserver.go). No other engine did, so the same mock rendered as a picture in a codex
// session and as a dead chip in a claude one — which is where nearly every session runs, a BYOK
// provider included (`runtime: claude` is still the claude engine).
//
// This runs at the flush rather than in the reader that parses the engine's stdout: uploading opens
// a file and posts it, and that reader goroutine is also what drains the engine's stdout, so
// stalling it stalls the engine's own writes (see the note on emitThrough). The flusher is already
// this session's ordered async poster, so a batch is rewritten in order, off the engine's back, and
// the run_event row the control plane stores carries the attachment ref.
//
// `roots` is what keeps this to files the reply owns: only a file really inside the session's own
// checkout or its uploads dir is eligible, links resolved, and it is sent as it was opened
// (localFileScope). A path that fails that, and an upload that fails, leave the text exactly as
// written — a chip the user can ask about beats a silently dropped line. A path refused only for
// being outside those directories also gets one line at the end of the reply that says so
// (outsideReplyFilesNote), and a link to a local file that is not there gets one too (missingReplyFilesNote); a failed
// upload of a file inside them does not, as before.
func attachLocalReplyFiles(ctx context.Context, t *Transport, sessionID string, events []RunEvent, roots []string, memo *replyAttachmentIDs) {
	if t == nil || memo == nil || len(events) == 0 {
		return
	}
	upload := memo.uploader(t, sessionID)
	resolveDrive := func(ctx context.Context, p string) (string, error) {
		entry, err := driveStat(ctx, t, p)
		return entry.ID, err
	}
	for i := range events {
		if events[i].Type != evAssistant {
			continue
		}
		text, _ := events[i].Payload["text"].(string)
		// `](` is in every markdown link; skipping the rest avoids running the regex over prose that
		// cannot hold one. Deltas (`evTextDelta`) are left alone: they are a live-typing animation
		// and carry partial text, so a link in one is not there to be resolved yet.
		if !strings.Contains(text, "](") {
			continue
		}
		var unstyled []string
		rewritten, outside, missing := rewriteLocalMarkdownLinks(ctx, text, roots, upload, resolveDrive, func(link string, problems []string) {
			unstyled = append(unstyled, "`"+link+"`: "+strings.Join(problems, "; "))
		})
		// A SubAgent's text rides the parent's stream (rewriteSubagentEvent) under the parent's turn, but the parent
		// did not write it: telling the parent to fix it would wake it for a link it never made. Its files are
		// still attached above, and its line still says what was not.
		if _, child := events[i].Payload["subagentRunId"]; !child {
			memo.remember(events[i].TurnID, roots, outside, missing)
			memo.rememberUnstyled(unstyled)
		}
		// A failed flush restores the batch it already rewrote, so a retry sees the note it added.
		if note := outsideReplyFilesNote(outside) + missingReplyFilesNote(missing); note != "" && !strings.HasSuffix(rewritten, note) {
			rewritten += note
		}
		events[i].Payload["text"] = rewritten
	}
}

// outsideReplyFilesNote is the line a reply gets when it links files the runner would not attach,
// because they are outside the session's working directory and uploads directory: without it the
// user sees a broken image or a dead chip and nothing says why. "" when there are none.
func outsideReplyFilesNote(paths []string) string {
	if len(paths) == 0 {
		return ""
	}
	names := make([]string, len(paths))
	for i, path := range paths {
		names[i] = "`" + path + "`"
	}
	if len(paths) == 1 {
		return "\n\n_Not attached: " + names[0] + " is outside this session's working directory and uploads directory, so you cannot open it._"
	}
	return "\n\n_Not attached: " + strings.Join(names, ", ") + " are outside this session's working directory and uploads directory, so you cannot open them._"
}

// missingReplyFilesNote is the line a reply gets when it links local files that do not exist where the runner looked:
// the link would render as a dead image or chip, and the agent that wrote it would never learn the file is not there.
// "" when there are none.
func missingReplyFilesNote(paths []string) string {
	if len(paths) == 0 {
		return ""
	}
	names := make([]string, len(paths))
	for i, path := range paths {
		names[i] = "`" + path + "`"
	}
	if len(paths) == 1 {
		return "\n\n_Not attached: " + names[0] + " does not exist in this session's working directory or uploads directory._"
	}
	return "\n\n_Not attached: " + strings.Join(names, ", ") + " do not exist in this session's working directory or uploads directory._"
}

// replyAttachmentIDs remembers what a path uploaded to, for the life of one session run. A flush
// that fails is retried with its batch restored (flushWithContext), and an agent may link the same
// mock in two replies; without this, each attempt uploads another copy of the file and mints
// another id for the same bytes. A path is remembered with the size and modification time of the
// file it was: an agent that redraws a mock in place and links it again in a later turn of the same
// warm run has written new bytes, and must not get the first drawing's id back.
type replyAttachmentIDs struct {
	mu  sync.Mutex
	ids map[string]string
	// What replies linked that could not be attached since the agent's last turn, and the directories that work.
	roots, outside, missing []string
	// The HTML pages replies linked whose stylesheets could not all be put inside the copy uploaded, each with what
	// failed (standaloneHTML). The agent hears of these at its next turn, and no turn is queued for them: a file
	// refused or too large would only be refused again.
	unstyled []string
	// The turn the last of those replies was written in, and the turn Orbit queued to have the agent fix one
	// (takeSelfFix): a reply written in that turn is not fixed again.
	turnID, selfFixTurnID string
}

// remember keeps the links a reply made that could not be attached, for replyFileCorrection.
func (a *replyAttachmentIDs) remember(turnID string, roots, outside, missing []string) {
	if len(outside) == 0 && len(missing) == 0 {
		return
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	a.turnID = turnID
	a.roots = roots
	a.outside = appendMissingStrings(a.outside, outside)
	a.missing = appendMissingStrings(a.missing, missing)
}

// rememberUnstyled keeps the pages whose stylesheets could not all be put inside them, for takeCorrection.
func (a *replyAttachmentIDs) rememberUnstyled(pages []string) {
	if len(pages) == 0 {
		return
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	a.unstyled = appendMissingStrings(a.unstyled, pages)
}

func appendMissingStrings(have, add []string) []string {
	for _, s := range add {
		found := false
		for _, h := range have {
			found = found || h == s
		}
		if !found {
			have = append(have, s)
		}
	}
	return have
}

// takeCorrection is the note for the agent's next turn (replyFileCorrection), once: "" when its replies since the
// last turn linked nothing that could not be attached.
func (a *replyAttachmentIDs) takeCorrection() string {
	a.mu.Lock()
	defer a.mu.Unlock()
	note := replyFileCorrection(a.roots, a.outside, a.missing)
	if styles := unstyledPagesCorrection(a.unstyled); styles != "" {
		note = withReplyFileCorrection(styles, note)
	}
	a.outside, a.missing, a.unstyled = nil, nil, nil
	return note
}

// unstyledPagesCorrection is what the agent is told when an HTML page it linked was uploaded without some of the
// stylesheets it links: the user sees that page without them. "" when there are none.
func unstyledPagesCorrection(pages []string) string {
	if len(pages) == 0 {
		return ""
	}
	return "[Orbit: an HTML page your last reply linked is shown to the user without some of its styles, because Orbit " +
		"could not put them inside the copy it uploaded: " + strings.Join(pages, "; ") + ". If the styles matter, put " +
		"them in a <style> block in the page, or next to it in the same directory, and link the page again.]"
}

// selfFix is what the agent is told in a turn of its own, queued as the turn that linked the files ends
// (requestReplyFileSelfFix): replyFileCorrection, and how to answer it. "" when turnID's replies linked nothing that
// could not be attached, and when turnID is itself the turn that answered such a note: one that fails again ends
// with the line under its reply, and the agent hears of it at its next turn.
func (a *replyAttachmentIDs) selfFix(turnID string) string {
	a.mu.Lock()
	defer a.mu.Unlock()
	if turnID == "" || a.turnID != turnID || turnID == a.selfFixTurnID {
		return ""
	}
	note := replyFileCorrection(a.roots, a.outside, a.missing)
	if note == "" {
		return ""
	}
	// The uploads directory is the second root (replyFileRoots): a copy there stays out of the project's own files.
	where := ""
	if len(a.roots) > 1 {
		where = " Prefer `" + a.roots[1] + "`, which is outside the project's files."
	}
	return strings.TrimSuffix(note, "]") + where +
		" Do it now, then reply with the corrected links only: do not repeat the rest of your reply. If a file does not exist anywhere, say so in one line.]"
}

// selfFixQueued records that the control plane queued fixTurnID to answer selfFix: the agent has been told, so the
// next turn's correction says nothing of these links.
func (a *replyAttachmentIDs) selfFixQueued(fixTurnID string) {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.selfFixTurnID = fixTurnID
	a.outside, a.missing = nil, nil
}

// replyFileCorrection is what the agent is told at the start of its next turn when a reply linked a file the runner
// could not attach (design D5): the reply-files paragraph is one sentence, and this says the rest where it applies,
// naming the path and the directories that work. "" when there is nothing to correct.
func replyFileCorrection(roots, outside, missing []string) string {
	if len(outside) == 0 && len(missing) == 0 {
		return ""
	}
	quote := func(paths []string) string {
		names := make([]string, len(paths))
		for i, p := range paths {
			names[i] = "`" + p + "`"
		}
		return strings.Join(names, ", ")
	}
	var parts []string
	if len(outside) > 0 {
		parts = append(parts, quote(outside)+" is outside the directories a reply can link from")
	}
	if len(missing) > 0 {
		parts = append(parts, quote(missing)+" does not exist")
	}
	return "[Orbit: your last reply linked a file the user cannot open: " + strings.Join(parts, "; ") + ". Only a file inside " +
		quote(roots) + " is attached: copy it into one of them and link the copy.]"
}

// withReplyFileCorrection is text as the engine is to read it: led by the correction, when there is one.
func withReplyFileCorrection(text, note string) string {
	switch {
	case note == "":
		return text
	case text == "":
		return note
	}
	return note + "\n\n" + text
}

// replyFileWakeQueued is the outcome of a reply-file wake the control plane filed as a turn.
const replyFileWakeQueued = "ENQUEUED"

// requestReplyFileSelfFix asks the control plane for a turn that has the agent put the files its reply linked where a
// reply can carry them, as the turn that linked them is about to be reported complete: the completion then finds a
// turn queued, the session stays running, and the person sees the files without sending another message. Until this,
// the agent heard of such a link only at its next turn (takeCorrection), which the person had to start.
//
// Only for a turn that succeeded, in a session whose agent may write: one in plan mode cannot copy a file, and a
// scheduled check-only run changes nothing. A stopped, failed or shell turn asks for nothing, nor does a runner on
// its way down. Anything but a queued turn (an older control plane's 404 among them) leaves the memo as it was, so
// the next turn's correction still says it.
func requestReplyFileSelfFix(memo *replyAttachmentIDs, job *ClaimedSession, req TurnCompleteRequest, stopping bool,
	wake func(turnID, message string) (replyFileWakeReceipt, error)) {
	if memo == nil || job == nil || stopping || req.Status != stSucceeded || req.Subtype == "shell" ||
		job.Agent.PermissionMode == "plan" || job.Agent.ScheduledCheckOnly {
		return
	}
	note := memo.selfFix(req.TurnID)
	if note == "" {
		return
	}
	receipt, err := wake(req.TurnID, note)
	if err != nil {
		logln("could not queue a turn to fix the reply files of", job.SessionID+":", err)
		return
	}
	if receipt.Outcome != replyFileWakeQueued {
		return
	}
	logln("queued a turn for", job.SessionID, "to fix the files its reply linked:", receipt.TurnID)
	memo.selfFixQueued(receipt.TurnID)
}

// leadWithReplyFileCorrection is text, a message's words as its engine is to read them, led by the correction when
// the session's replies since its last turn linked a file that could not be attached: what Claude's loop does where
// it feeds a message (runClaudeSessionProcess), for the engines whose prompts are built elsewhere. Only a message
// is led: a steer joins a turn already running, and a SubAgent's prompt, built by the same functions for a session
// of the same id, is no turn of the inbox and has no kind. A session with no memo, which only a running supervisor
// keeps, is told nothing.
func leadWithReplyFileCorrection(sessionID string, resp *RunInboxResponse, text string) string {
	if resp.Kind != "message" {
		return text
	}
	memo, ok := replyFileMemos.Load(sessionID)
	if !ok {
		return text
	}
	return withReplyFileCorrection(text, memo.(*replyAttachmentIDs).takeCorrection())
}

// replyFileMemos is each running session's replyAttachmentIDs: the flush that attaches a reply's files and the loop
// that feeds the agent its next message are different functions of one session, and share this.
var replyFileMemos sync.Map

func replyFilesOf(sessionID string) *replyAttachmentIDs {
	memo, _ := replyFileMemos.LoadOrStore(sessionID, newReplyAttachmentIDs())
	return memo.(*replyAttachmentIDs)
}

func newReplyAttachmentIDs() *replyAttachmentIDs {
	return &replyAttachmentIDs{ids: map[string]string{}}
}

func (a *replyAttachmentIDs) uploader(t *Transport, sessionID string) artifactUploader {
	return func(ctx context.Context, file *os.File, path, mimeType string) (string, error) {
		key := replyFileVersion(file, path)
		a.mu.Lock()
		id, cached := a.ids[key]
		a.mu.Unlock()
		if cached {
			return id, nil
		}
		var err error
		for attempt := 1; ; attempt++ {
			id, err = t.uploadSessionAttachmentFileWithin(ctx, replyAttachmentUploadTimeout, sessionID, file, mimeType, filepath.Base(path))
			var netErr net.Error
			if err == nil || attempt == replyAttachmentUploadAttempts || ctx.Err() != nil || !errors.As(err, &netErr) {
				break
			}
			logln("assistant attachment upload of", path, "failed, trying again:", err)
			if _, err = file.Seek(0, io.SeekStart); err != nil {
				break
			}
		}
		if err != nil {
			return "", err
		}
		a.mu.Lock()
		a.ids[key] = id
		a.mu.Unlock()
		return id, nil
	}
}

// replyFileVersion names the bytes an opened reply file holds: its path, with the size and
// modification time of the file that is open. Without a stat, the path alone.
//
// A standalone copy of an HTML page (standaloneHTML) is written anew for every flush, so its own time says nothing:
// it goes by what it holds, which also changes when only a stylesheet it took in was edited.
func replyFileVersion(file *os.File, path string) string {
	info, err := file.Stat()
	if err != nil {
		return path
	}
	if strings.HasPrefix(filepath.Base(file.Name()), standaloneHTMLTempPrefix) {
		sum := sha256.New()
		if _, err := io.Copy(sum, io.NewSectionReader(file, 0, info.Size())); err == nil {
			return fmt.Sprintf("%s\x00sha256:%x", path, sum.Sum(nil))
		}
	}
	return fmt.Sprintf("%s\x00%d\x00%d", path, info.Size(), info.ModTime().UnixNano())
}
