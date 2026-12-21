import SwiftUI
import OrbitKit

/// A failure that fixes itself, in the transcript: a spent account quota, or the provider briefly
/// unable to answer. The runtime reports both as ordinary assistant text ("You've hit your session
/// limit · resets 6:20pm", "API Error: 529"), which reads like the agent's own reply — so this card
/// replaces it with what is actually happening: the message goes out again by itself, here is when,
/// and here is how to take over.
///
/// Every decision (wording, which controls, escalate or stay neutral) is `AutoRetryLogic`, unit
/// tested on Linux; this only renders it. Web parity: `AutoRetryCard` in Transcript.tsx.
struct AutoRetryCardView: View {
    @Environment(\.l10n) private var l10n
    @Environment(AppModel.self) private var app
    let console: ConsoleModel
    let notice: AutoRetryNotice

    var body: some View {
        content
            // The armed retry is a fact about the session, not the transcript, and the poll behind
            // it goes quiet exactly when a turn settles (see `WorktreeModel.startPolling`) — so the
            // card asks for it once, when it appears. Outside `content` so switching to the ticking
            // form when a retry turns up doesn't re-run the fetch.
            // …and, when this client's window holds no message to re-send, what the server would
            // re-send: a run's message is thousands of events behind the tail, and a card that
            // decided from the window alone offered no Retry at all (see `retryMessageText`).
            .task {
                if !notice.stale {
                    await console.refreshRetryState()
                    await console.refreshRetryText()
                }
            }
    }

    @ViewBuilder
    private var content: some View {
        // A second hand only where there is one to move. A settled card, and a live one with
        // nothing armed, are static text — and a transcript can hold many of those, so ticking them
        // all once a second would be a battery cost with nothing on screen to show for it.
        if notice.stale || console.armedRetryAt == nil {
            card(now: Date())
        } else {
            TimelineView(.periodic(from: .now, by: 1)) { ctx in card(now: ctx.date) }
        }
    }

    @ViewBuilder
    private func card(now: Date) -> some View {
        // Read once per render: this body re-runs every second while a retry counts down, and
        // `retryMessageText` walks the transcript backwards to find it.
        let retryText = console.retryMessageText
        let s = AutoRetryLogic.state(notice: notice,
                                     live: !notice.stale,
                                     retryAt: console.armedRetryAt,
                                     attempts: console.retryAttempts,
                                     provider: console.outageProviderName,
                                     runnerName: console.runnerName,
                                     hasRetryText: !retryText.isEmpty,
                                     nothingToResend: console.retryContinues,
                                     now: now,
                                     takenOver: console.autoRetryTakenOver,
                                     cursor: console.cursorQuota,
                                     l10n: l10n)
        VStack(alignment: .leading, spacing: 8) {
            Label(s.title, systemImage: s.needsYou ? "exclamationmark.triangle.fill" : "clock.fill")
                .foregroundStyle(s.needsYou ? Color.orange : Color.secondary)
                .font(.orbitProse.bold())
            Text(s.body).font(.orbitLabel).foregroundStyle(.secondary)
            if let answer = s.cursorAnswer { cursorLine(answer, elsewhere: s.cursorElsewhere) }
            if s.showsMessage {
                Text(notice.shownMessage)
                    .font(.orbitLabel).foregroundStyle(.secondary).textSelection(.enabled)
            }
            if let countdown = s.countdown { whenRow(s, countdown: countdown, now: now) }
            if s.showsAutoRow { autoRow(s) }
            if s.firing {
                Label(s.firingText, systemImage: "arrow.clockwise")
                    .font(.orbitLabel).foregroundStyle(.secondary)
            }
            if let title = s.retryNowTitle { retryRow(s, title: title, retryText: retryText) }
            if s.offersOtherModel, let next = console.nextRetryModel { otherModelRow(s, next) }
            // Where the Retry button was, so the answer arrives where the press did. The card has
            // stopped offering to re-send and says what happened instead.
            if let takenOver = s.takenOver {
                TaskRunHandoffCard(conflict: takenOver,
                                   onOpenRun: { app.route(to: .session($0)) },
                                   onDismiss: { console.dismissRunConflict() })
            }
        }
        .padding(10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(s.needsYou ? Color.orange.opacity(0.08) : Color.secondary.opacity(0.08),
                    in: RoundedRectangle(cornerRadius: 10))
    }

    /// Cursor CLI's answer, whose plan ran out and until when — and, since a conversation that has
    /// started can't move to another account yet (D5), a new session on one with room, one press away
    /// (board iOS 5 ⑧, web parity).
    private func cursorLine(_ answer: String, elsewhere: String?) -> some View {
        var text = AttributedString(answer)
        if let elsewhere {
            text += AttributedString(" ")
            for part in l10n.segments(OrbitL10n.Sessions.transcriptCursorElsewhere, ["account": .text(elsewhere)]) {
                switch part {
                case .text(let words): text += AttributedString(words)
                case .tag(_, let children):
                    var link = AttributedString(Self.words(children))
                    link.link = Self.startElsewhereURL
                    text += link
                }
            }
        }
        return Text(text)
            .font(.orbitLabel)
            .foregroundStyle(.secondary)
            .environment(\.openURL, OpenURLAction { url in
                guard url == Self.startElsewhereURL else { return .leaving(url) }
                startElsewhere()
                return .handled
            })
    }

    /// The card's own link to a new session on another account; never leaves the app.
    private static let startElsewhereURL = URL(string: "orbit-cursor:start-elsewhere")!

    /// A new draft in this session's workspace, on Cursor CLI and the account the card names.
    private func startElsewhere() {
        guard let agentID = console.agentID, let account = console.cursorElsewhereAccount else { return }
        app.consoleRegistry?.queueDraftAccount(agentID: agentID, engine: CursorRuntime.engine, account: account)
        app.composeWithAgent(agentID)
    }

    /// A quota leads with the absolute moment its window resets — a time the reader may need to
    /// plan around — with the countdown beside it. A provider error's couple of minutes are the
    /// whole story. A continue says "Continues": the moment is when the platform will pick the
    /// session back up, not when a window resets, and nothing of anybody's is being re-sent.
    private func whenRow(_ s: AutoRetryLogic.State, countdown: String, now: Date) -> some View {
        let left = OrbitL10n.Argument.text(l10n.countdownWords(countdown))
        let line: [OrbitL10n.Segment]
        if s.showsResetAt, let at = console.armedRetryAt {
            line = l10n.segments(s.continues ? OrbitL10n.Sessions.transcriptContinuesAt : OrbitL10n.Sessions.transcriptResetsAt,
                                 ["time": .text(resetAt(at, now: now)), "countdown": left])
        } else {
            line = l10n.segments(s.continues ? OrbitL10n.Sessions.transcriptContinuingIn : OrbitL10n.Sessions.transcriptRetryingIn,
                                 ["countdown": left])
        }
        return line.reduce(Text("")) { row, part in
            switch part {
            case .text(let words): return row + Text(words)
            // The moment itself (tag 0) is what the line is read for.
            case .tag(let tag, let children):
                return row + (tag == 0 ? Text(Self.words(children)).bold() : Text(Self.words(children)))
            }
        }
        .font(.orbitLabel)
    }

    private static func words(_ parts: [OrbitL10n.Segment]) -> String {
        parts.map { if case .text(let words) = $0 { return words } else { return "" } }.joined()
    }

    /// A real two-state switch: off is rendered, not implied by the row disappearing, so the state
    /// the user just chose stays legible instead of vanishing with the control that set it.
    private func autoRow(_ s: AutoRetryLogic.State) -> some View {
        HStack(alignment: .firstTextBaseline) {
            VStack(alignment: .leading, spacing: 2) {
                Text(s.autoLabel).font(.orbitLabel)
                Text(s.autoDetail).font(.orbitMeta).foregroundStyle(.secondary)
            }
            Spacer(minLength: 8)
            Toggle(l10n.t(OrbitL10n.Sessions.transcriptAutoRetry), isOn: Binding(
                get: { s.armed },
                set: { on in
                    guard !on || s.rearmAt != nil else { return }
                    Task { await console.setAutoRetry(armedAt: on ? s.rearmAt : nil) }
                }))
                .labelsHidden()
                .toggleStyle(.switch)
        }
    }

    private func retryRow(_ s: AutoRetryLogic.State, title: String, retryText: String) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            // Quoted for the same reason as the sign-in card's: by now it has scrolled away, and on
            // a first-turn limit it was never in the transcript at all. When the bubble is the line
            // directly above, it is neither — see `AutoRetryNotice.afterUserMsg`.
            if s.quotesRetryText {
                Text(l10n.t(OrbitL10n.Sessions.transcriptWillResend)).font(.orbitMeta).foregroundStyle(.secondary)
                Text(retryText)
                    .font(.orbitLabel).foregroundStyle(.secondary).lineLimit(2)
                    .padding(.horizontal, 8).padding(.vertical, 6)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(Color.secondary.opacity(0.12), in: RoundedRectangle(cornerRadius: 8))
            }
            Button(title) { Task { await console.retryLastMessage() } }
                .buttonStyle(.bordered)
                // A press already in flight is not offered a second one: `retryInFlight` is set the
                // moment the first lands, before `send` has committed to anything (criterion 19).
                .disabled(console.sending || console.retryInFlight)
            if let note = s.retryNowNote {
                Text(note).font(.orbitMeta).foregroundStyle(.secondary)
            }
        }
    }

    /// The provider could not answer on this model; another may (docs/mocks/agy-output-retries). A row of
    /// its own, so the note under Retry ("this could fail again") is not read as said of the other model.
    private func otherModelRow(_ s: AutoRetryLogic.State, _ next: ModelOption) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Text(l10n.t(OrbitL10n.Sessions.transcriptOrAnotherModel)).font(.orbitMeta).foregroundStyle(.secondary)
            Button(l10n.t(s.continues ? OrbitL10n.Sessions.transcriptContinueOn : OrbitL10n.Sessions.transcriptRetryOn,
                          ["model": .text(next.name)])) {
                Task { await console.retryOnModel(next.id) }
            }
            .buttonStyle(.bordered)
            .disabled(console.sending || console.retryInFlight)
        }
    }

    // Built once and reused: a formatter allocation spins up an ICU date parser, and this sits
    // inside a view that re-renders every second while a retry counts down.
    private static let time: DateFormatter = {
        let f = DateFormatter()
        f.timeStyle = .short
        f.dateStyle = .none
        return f
    }()
    private static let dayAndTime: DateFormatter = {
        let f = DateFormatter()
        f.timeStyle = .short
        f.dateStyle = .medium
        return f
    }()

    /// "6:20 PM" today, "Aug 6, 2026 at 1:00 PM" beyond it — a bare time on another day misleads.
    private func resetAt(_ at: Date, now: Date) -> String {
        let today = Calendar.current.isDate(at, inSameDayAs: now)
        guard l10n.language == .en else {
            return today ? l10n.formatTime(at) : "\(l10n.formatDate(at)) \(l10n.formatTime(at))"
        }
        return today ? Self.time.string(from: at) : Self.dayAndTime.string(from: at)
    }
}
