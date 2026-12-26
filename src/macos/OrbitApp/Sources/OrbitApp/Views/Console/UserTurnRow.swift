import SwiftUI
import OrbitKit

/// What a turn still waiting on the queue has that a delivered one does not. Everything else its
/// row says — "Not delivered", how far a steer has got — is the bubble's own and reads the same in
/// both states.
struct QueuedControls {
    /// Takes the turn back off the queue (`ConsoleModel.cancelQueued`): a card's Cancel, a watch
    /// wake's Withdraw. Nil until the server's turn id is known — the DELETE keys on it — and for a
    /// steer: written into the running turn rather than queued behind it, it is taken back by its
    /// own Withdraw (`SteerControls`), and only while nothing has read it.
    let onCancel: (() -> Void)?

    init(bubble: UserBubble, cancel: @escaping () -> Void) {
        onCancel = bubble.turnId == nil || bubble.steer ? nil : cancel
    }
}

/// What a steer the reader typed has while nothing has read it, wherever it is drawn — still on the
/// server's queue, or written into the running turn: the way to take it back
/// (`ConsoleModel.withdrawSteer`), drawn beside how far it got, and whether that has been asked for
/// and not yet answered.
struct SteerControls {
    /// Nil wherever there is nothing to take back (`SteerDelivery.offersWithdraw`): no steer, no
    /// words of the reader's, or one the engine has read, failed or cannot drop unread.
    let onWithdraw: (() -> Void)?
    /// Asked for and not yet answered: the bubble reads "Withdrawing…" and offers nothing more.
    let withdrawing: Bool

    init(bubble: UserBubble, withdrawing asked: Set<String>, withdraw: @escaping () -> Void) {
        onWithdraw = SteerDelivery.offersWithdraw(bubble) ? withdraw : nil
        withdrawing = bubble.turnId.map { asked.contains($0) } ?? false
    }
}

/// One user turn, drawn as the card it is — or as the owner's own bubble when it is none — both where
/// the transcript holds it (`TranscriptItemView`) and while it still waits on the queue
/// (`TranscriptRow.queued`, with `queued` set). This is the one place that decides which card a turn
/// is: the queue tail used to ask the same questions in a second chain of its own, which every card
/// reached later than the transcript did, or never (`taskStart`). A queued turn differs only in what
/// is the queue's: its Cancel and its dashed outline — and in its words, which still hold the blocks
/// that delivery moves into the note.
///
/// The order is the browser's (`NodeView`): who sent it, then the control plane's cards — each off the
/// payload recorded beside the turn (`UserBubble.cards`), never out of its words — and only then the
/// shapes the words can take, with the owner's bubble last.
struct UserTurnRow: View {
    @Environment(\.l10n) private var l10n
    let bubble: UserBubble
    /// What only a turn still waiting on the queue has; nil for one the transcript holds.
    var queued: QueuedControls? = nil
    /// What a steer has, queued or delivered; nil where there is no console to act through.
    var steer: SteerControls? = nil
    /// The words of a message that never reached the engine, back in the composer: nil unless
    /// `SteerDelivery.offersPutBack` says so and there is a console to act through.
    var putBack: (() -> Void)? = nil
    /// Scrolls a delivery card to the item's own card in this conversation; nil where there is no
    /// console to scroll (board card-ui-polish ②).
    var revealItemCard: ((String) -> Bool)? = nil
    /// Live sandbox status by id so a "Sandbox running" notice reflects when the sandbox stops.
    var sandboxLookup: ((String) -> SessionSandbox?)? = nil
    /// Opens a sandbox in the session's Sandboxes band, for a notice's `Open in Sandboxes ›`; nil where there is
    /// no console, and the band only opens on one the session lists.
    var revealSandbox: ((String) -> Void)? = nil
    /// The item a record link or a search hit asked for: this turn's long message opens if it is that one.
    @Environment(\.revealedItemID) private var revealedItemID

    var body: some View {
        let b = bubble
        let undelivered: Bool = b.undelivered || b.delivery == "failed"
        let cancel: (() -> Void)? = queued?.onCancel
        // Where a wake's block is: once delivered, the note the apiserver recorded beside the echo;
        // while queued, the turn's own words — nothing has been recorded yet (web parity: the queued
        // tail reads `q.content`).
        let wakeNote: String? = queued == nil ? b.note : b.text
        // Another Orbit session's message (`session_send` / `project_send`): somebody's words, but
        // not the reader's, so not the reader's bubble. Who sent it is what the control plane recorded
        // beside the turn (`sessionMessage`, `SessionMessage.parse`), so it is asked FIRST — before
        // anything is read out of the words, which are the sending agent's to choose and could take a
        // wake's shape — as the browser asks it (`NodeView`). No payload, the old reading. Cancel
        // hands none of it back to the composer (`ComposerLogic.restorableText`).
        //
        // An exception item's delivery is the control plane's too, and for a stronger reason than
        // the wakes below: nobody typed it at all. What the turn says is a paragraph written for the
        // AGENT — the tools to call, the ids to call them with — so drawing it as a message is both
        // wrong about who sent it and unreadable as a record: the item's kind, its title, the files a
        // merge conflicted on and whether the work has landed are all in the payload recorded beside
        // it (`openItemDelivery`, `OpenItemDelivery.parse`). That holds from the moment it is QUEUED,
        // not from the moment a runner takes it, so the queue draws the same card. With no payload the
        // turn keeps its old reading — this is checked before the wakes, as the browser checks it.
        if let card = b.sessionMessage {
            // Keep the sender's narrower-mode notice; appended note entries are not drawn.
            let narrower = SessionMessageCard.narrowerLine(b.note, l10n: l10n)
            SessionMessageCardView(card: card, text: b.text, ts: b.ts,
                                   undelivered: undelivered, narrower: narrower,
                                   onCancelQueued: cancel,
                                   revealed: revealedItemID == b.id)
        } else if let card = b.itemCard {
            // Nobody typed this turn: draw the delivery card rather than the reader's own bubble.
            OpenItemDeliveryCardView(card: card, text: b.text, ts: b.ts,
                                     undelivered: undelivered,
                                     onCancelQueued: cancel,
                                     revealItemCard: revealItemCard)
        } else if let card = b.ownerAnswer, b.sessionReplies?.isEmpty ?? true {
            // The owner's answer handed to the coordinator is the platform's message too: the question
            // replayed in full and the answer, written for the AGENT — as a bubble, the reader's own
            // question asked a second time. What the reader needs is that it was sent and when, so it
            // is the question's own Answered card where the conversation holds its record, else one
            // line (`ownerAnswer`, `OwnerAnswer.parse`) — either opening to those words, queued or
            // delivered alike. Outcomes riding on it are the replies branch's below. No payload, the
            // old reading.
            OwnerAnswerLineView(card: card, text: b.text, undelivered: undelivered,
                                onCancelQueued: cancel)
        } else if let card = b.coordinatorDelivery, b.sessionReplies?.isEmpty ?? true {
            // A fact told to this session — what its coordinator is told about a committed fact, or the
            // answer to its criteria proposal — is the platform's message too: a headline and paragraphs
            // of protocol written for the AGENT, which as the reader's bubble filled a screen with words
            // they never wrote and, undelivered, offered to put them back in the composer. One line
            // (`coordinatorDelivery`, `CoordinatorDelivery.parse`) that opens to those words, queued or
            // delivered alike — and the sticky bar's anchor (`StickySummary.isAnchor`). Outcomes riding
            // on it are the replies branch's below. No payload, the old reading.
            CoordinatorDeliveryLineView(card: card, text: b.text, undelivered: undelivered,
                                        onCancelQueued: cancel)
        } else if let card = b.taskStart {
            // A task run's opening turn is the brief written for the agent — the task, then four
            // steps of protocol — and nobody typed it either. With the task recorded beside it
            // (`taskStart`, `TaskStart.parse`) it is drawn as that task; its inputs keep the bubble's
            // own image and file rows under it, with no words in the owner's name. A
            // resumed run's brief waits on the queue as the same card.
            VStack(alignment: .leading, spacing: 6) {
                TaskStartCardView(card: card, text: b.text, ts: b.ts,
                                  undelivered: undelivered,
                                  onCancelQueued: cancel)
                if !b.attachments.isEmpty {
                    UserBubbleView(bubble: inputsOnly(b))
                }
            }
        } else if let card = b.scheduledRun {
            // A scheduled run's opening turn is the control plane's block and the schedule's prompt,
            // written for the agent — nobody typed it either. With the run recorded beside it
            // (`scheduledRun`, `ScheduledRunCard.parse`) it is drawn as the run it starts; a turn
            // without the payload keeps the bubble (web parity: `Transcript.tsx`'s scheduledRun).
            ScheduledRunCardView(card: card, text: b.text, ts: b.ts,
                                 undelivered: undelivered,
                                 onCancelQueued: cancel)
        } else if let started = b.startedCard {
            // The message telling the coordinator its project was started: prose for the agent,
            // drawn as the card the payload recorded beside it (`projectStarted`,
            // `ProjectStarted.parse`). No payload, the old reading.
            ProjectStartedCardView(card: started, text: b.text, ts: b.ts,
                                   undelivered: undelivered,
                                   onCancelQueued: cancel)
        } else if let card = b.reviewRequest {
            // A confirmation request handed to this conversation to review, and a reviewer's
            // return handed to the run (`ConfirmationReviewTurns.swift`): Orbit's turns, drawn as
            // their cards (web parity: NodeView).
            ReviewRequestedCardView(card: card, ts: b.ts,
                                    undelivered: undelivered,
                                    onCancelQueued: cancel)
        } else if let card = b.reviewReturn {
            SentBackByReviewerCardView(card: card, ts: b.ts,
                                       undelivered: undelivered,
                                       onCancelQueued: cancel)
        } else if let card = b.reviewAnswers {
            // The owner's answers handed to the reviewer once they confirmed (§7 Q5): Orbit's words
            // to the agent about the reader, drawn as what the reader did (web parity: NodeView).
            YouConfirmedCardView(card: card, text: b.text,
                                 undelivered: undelivered,
                                 onCancelQueued: cancel)
        } else if let card = b.evidenceReview {
            // Five more of Orbit's own turns (`OrbitTurnCards.swift`, web parity: NodeView). The three
            // a block is rendered into at delivery carry nobody's words: what the agent read is the
            // note once delivered and the turn's own words while it waits, folded at the card's foot.
            EvidenceToReviewCardView(card: card, told: told(b), ts: b.ts,
                                     undelivered: undelivered, onCancelQueued: cancel)
                .orbitCardWidth()
        } else if let card = b.evidenceSendBack {
            EvidenceSentBackCardView(card: card, text: b.text, ts: b.ts,
                                     undelivered: undelivered,
                                     onCancelQueued: cancel)
                .orbitCardWidth()
        } else if let card = b.runQuestion {
            RunQuestionCardView(card: card, told: told(b), ts: b.ts,
                                undelivered: undelivered, onCancelQueued: cancel)
                .orbitCardWidth()
        } else if let card = b.runNotice {
            RunNoticeCardView(card: card, told: told(b), ts: b.ts,
                              undelivered: undelivered, onCancelQueued: cancel)
                .orbitCardWidth()
        } else if let card = b.taskFailure {
            TaskFailureCardView(card: card, told: told(b), ts: b.ts,
                                undelivered: undelivered, onCancelQueued: cancel)
                .orbitCardWidth()
        } else if let card = LandingFix.parse(clientTurnId: b.clientTurnId, text: b.text) {
            // A failed landing handed to the task's own session (revision 42, §12.5 W6; board
            // landing-fix-own-session 02 b): Orbit's turn, read back from its own words into the card.
            LandingFixCardView(card: card, ts: b.ts, attachments: b.attachments, undelivered: undelivered, onCancelQueued: cancel)
        } else if let card = b.sessionOpening {
            // The opening of a session Orbit opened with a brief of its own: one row saying why.
            SessionOpeningRowView(card: card, text: b.text,
                                  undelivered: undelivered, onCancelQueued: cancel)
        } else if let replies = b.sessionReplies, !replies.isEmpty {
            // The outcomes of this session's own requests, handed back (`sessionReplies`,
            // `SessionReply.parse`): a reply turn carries nobody's words, and a message of the
            // owner's may carry outcomes that were held for it — then the owner's words are their
            // bubble, first, and the outcomes follow as cards (web parity: NodeView). A queued reply
            // turn's words are still the blocks the cards draw, so it has no bubble.
            VStack(alignment: .leading, spacing: 6) {
                if queued == nil, !b.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                    // The owner's answer handed to the coordinator (its card or its line), or a fact
                    // told to this session, is still nobody's message.
                    if let answer = b.ownerAnswer {
                        OwnerAnswerLineView(card: answer, text: b.text, undelivered: undelivered)
                    } else if let delivery = b.coordinatorDelivery {
                        CoordinatorDeliveryLineView(card: delivery, text: b.text, undelivered: undelivered)
                    } else {
                        UserBubbleView(bubble: b)
                    }
                }
                SessionReplyCardsView(replies: replies, ts: b.ts,
                                      undelivered: undelivered, onCancelQueued: cancel,
                                      revealed: revealedItemID == b.id)
                .orbitCardWidth()
            }
        } else if let line = RunnerUpdateNow.resumeLine(b.text) {
            // The turn Orbit sent to continue a turn the owner's Update Now cut (D4): nobody typed it,
            // so it is one grey Orbit line, not the owner's bubble (web parity: `.runner-update-resume`).
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                Image(systemName: "smallcircle.filled.circle").font(.orbitMeta).foregroundStyle(.secondary)
                Text(l10n.storedLine(line))
                    .font(.orbitSubtext)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                    .help(b.text)
            }
            .accessibilityIdentifier("runner-update-resume")
        } else if queued == nil, let ending = OwnerRequests.resolutionTurnLabel(b.text, l10n: l10n) {
            // The turn Orbit queued when an owner request ended: prose and JSON for the agent, so one
            // divider rather than a bubble in the reader's name (web parity: `.owner-request-turn-divider`).
            HStack(spacing: 12) {
                VStack { Divider() }
                Text(ending)
                    .font(.orbitMeta)
                    .foregroundStyle(.secondary)
                    .multilineTextAlignment(.center)
                    .fixedSize(horizontal: false, vertical: true)
                    .help(b.text)
                VStack { Divider() }
            }
            .padding(.vertical, 4)
            .accessibilityIdentifier("owner-request-turn-divider")
        } else if let wake = WatchWakeText.parse(b.text) {
            // A turn a watch queued is the watch's to show, not a message the user typed: it opens
            // with a raw UUID and carries the whole payload the agent read (web parity: NodeView).
            // It is a line in the agent's stream, as a background job's news is, dashed while queued.
            WatchWakeCardView(wake: wake, text: b.text, ts: b.ts,
                              undelivered: undelivered, onWithdraw: cancel,
                              queued: queued != nil)
        } else if queued == nil, let workflow = WorkflowFinishedText.parse(wakeNote) {
            // An Orbit workflow's end: one pale purple strip (board subagent-workflow part 4 ②); the
            // parent's answer follows as its own reply. Anything else the note carried keeps its line.
            VStack(alignment: .leading, spacing: 6) {
                WorkflowFinishedStripView(wake: workflow)
                // A SubAgent's end the note carries draws nothing here either: its card shows it (see below).
                // A job's news draws nothing either (its card says it, `BgJobCard`): a wakeup keeps its line.
                if let wakeups = BgJobCard.wakeupsOnly(BackgroundWakeText.parse(
                    SubagentFinishedText.parse(workflow.rest)?.rest ?? workflow.rest)) {
                    BackgroundWakeCardView(wake: wakeups, ts: b.ts)
                }
                if undelivered {
                    Text(l10n.t(OrbitL10n.Sessions.messageUndelivered)).font(.orbitMeta).foregroundStyle(.orange)
                }
                if BackgroundWakeCard.drawsBubble(text: b.text) { UserBubbleView(bubble: b) }
            }
        } else if let subagent = SubagentFinishedText.parse(wakeNote) {
            // A SubAgent's end is the same kind of turn, in a block of its own, and it draws NOTHING: like
            // Claude Code's built-in Agent, the SubAgent is one card from start to end, and that card draws
            // how it ended (`SubagentCardEnd`, joined by run id). The rows leave such a turn out
            // (`SubagentCardEnd.drawsNothing`); what is left here is a wakeup that came due beside it, which
            // keeps its line (a job's news is its card's, `BgJobCard`), and words somebody typed, which keep
            // their bubble (web parity: NodeView).
            VStack(alignment: .leading, spacing: 6) {
                if let wakeups = BgJobCard.wakeupsOnly(BackgroundWakeText.parse(subagent.rest)) {
                    BackgroundWakeCardView(wake: wakeups, ts: b.ts,
                                           undelivered: undelivered,
                                           onCancelQueued: cancel,
                                           steerState: BackgroundWakeCard.steerState(
                                               steer: b.steer, delivery: b.delivery,
                                               undelivered: b.undelivered, l10n: l10n).map { _ in steerWords(b) },
                                           queued: queued != nil)
                }
                if queued == nil, BackgroundWakeCard.drawsBubble(text: b.text) {
                    UserBubbleView(bubble: b)
                }
            }
        } else if let jobNews = BackgroundWakeText.parse(wakeNote) {
            // A turn the control plane opened for a background job's news, or for a wakeup
            // coming due, is nobody's message either: the block IS the turn, so it is read off
            // the recorded note rather than the person's words, which are empty. A job's end, new
            // output or stall draws NOTHING (board C1): like a SubAgent, the job is one card from
            // start to end (`JobCardView`, joined by job id), and the agent still reads the block
            // unchanged; the rows leave such a turn out (`BgJobCard.drawsNothing`). A wakeup that came
            // due beside it keeps its line. One written into the running turn as a steer says how far
            // it got (web parity: `Transcript.tsx`'s `steer=`) — and, while it waits for the runner,
            // with no Cancel: a steer is taken back only by its own Withdraw.
            if let background = BgJobCard.wakeupsOnly(jobNews) {
            VStack(alignment: .leading, spacing: 6) {
                BackgroundWakeCardView(wake: background, ts: b.ts,
                                       undelivered: undelivered,
                                       onCancelQueued: cancel,
                                       steerState: BackgroundWakeCard.steerState(
                                           steer: b.steer, delivery: b.delivery,
                                           undelivered: b.undelivered, l10n: l10n).map { _ in steerWords(b) },
                                       queued: queued != nil)
                if queued == nil, BackgroundWakeCard.drawsBubble(text: b.text) {
                    UserBubbleView(bubble: b)
                }
            }
            } else if queued == nil, BackgroundWakeCard.drawsBubble(text: b.text) {
                UserBubbleView(bubble: b)
            }
        } else if queued == nil, OrbitEvent.draws(b) {
            // Nothing typed and only Orbit's blocks in the note, none of which a line above knew: still
            // nobody's message (owner rule 2026-11-16), so one generic line in the agent's stream rather
            // than an empty bubble on the reader's side (web parity: `OrbitEventLine.tsx`).
            OrbitEventLineView(note: b.note ?? "", ts: b.ts, undelivered: undelivered,
                               steerState: BackgroundWakeCard.steerState(steer: b.steer, delivery: b.delivery,
                                                                         undelivered: b.undelivered, l10n: l10n)
                                   .map { _ in steerWords(b) })
        } else if queued == nil, OrbitEvent.drawsWritten(b) {
            // Orbit wrote it in words of its own (a sandbox's state, a reply's unreachable files, a
            // platform notice) and no line above knew it: still nobody's message (owner 2026-12-05), so
            // the same system strip, parsing known notices into clean summaries (web parity: `orbitWrittenTurn`).
            // Each minute, so a running sandbox's time left keeps moving (web `useNow(60_000)`).
            TimelineView(.periodic(from: .now, by: 60)) { context in
                let parsed = OrbitEvent.parseWrittenNotice(b.text, now: context.date, sandboxLookup: sandboxLookup)
                let fallbackName = parsed == nil ? OrbitEvent.writtenName(b.text, l10n: l10n) : nil
                OrbitEventLineView(note: told(b),
                                   title: parsed?.title,
                                   name: parsed?.summary ?? fallbackName.map { _ in OrbitEvent.writtenName(b.text, l10n: l10n) },
                                   tone: parsed?.tone ?? OrbitEvent.writtenTone(fallbackName ?? ""),
                                   kind: parsed?.kind ?? .orbit,
                                   facts: parsed?.facts ?? [],
                                   badge: parsed?.badge,
                                   openSandbox: { id in
                                       guard let revealSandbox, sandboxLookup?(id) != nil else { return nil }
                                       return { revealSandbox(id) }
                                   },
                                   ts: b.ts,
                                   undelivered: undelivered,
                                   steerState: BackgroundWakeCard.steerState(steer: b.steer, delivery: b.delivery,
                                                                             undelivered: b.undelivered, l10n: l10n)
                                       .map { _ in steerWords(b) })
            }
        } else if let sender = b.externalSender {
            // Somebody other than the owner — a connected Feishu group's member, or a guest the owner
            // invited — sent it (`externalSender`, `ExternalSender.parse`): still their words in a bubble,
            // headed `From Feishu · <name>` or `From <name>` so it
            // does not read as the owner's own (web parity: `UserBubble`'s `.chat-user-from`).
            UserBubbleView(bubble: b, sender: sender, onCancelQueued: cancel, steer: steer, onPutBack: putBack)
        } else {
            UserBubbleView(bubble: b, onCancelQueued: cancel, steer: steer, onPutBack: putBack)
        }
    }

    /// How far a steer has got (`BackgroundWakeCard.steerState` says when a wake's line says it).
    private func steerWords(_ bubble: UserBubble) -> String {
        SteerDelivery.state(bubble.delivery, l10n: l10n).label
    }

    /// The block a platform turn was handed with: the note delivery recorded, else its own words
    /// (a queued turn's, which hold the block until delivery moves it into the note).
    private func told(_ bubble: UserBubble) -> String {
        guard queued == nil, let note = bubble.note, !note.isEmpty else { return bubble.text }
        return bubble.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? note : bubble.text + "\n\n" + note
    }

    /// The same bubble holding only its images and files: the brief stays in the task-start card.
    /// Not pending:
    /// whether the turn is still queued is the card's to say, not a second line under the images.
    private func inputsOnly(_ bubble: UserBubble) -> UserBubble {
        var inputs = bubble
        inputs.text = ""
        inputs.pending = false
        return inputs
    }
}
