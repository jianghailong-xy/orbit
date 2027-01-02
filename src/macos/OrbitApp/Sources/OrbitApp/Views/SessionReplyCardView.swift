import SwiftUI
import OrbitKit

/// The request a message is, as it stands now — the line under a "From [session]" card whose
/// message asked for a reply: "Asked for a reply · due 18:00" and its state, waiting or which of the
/// five outcomes it came to (docs/session-request-reply-contract.md §6).
///
/// Read live (`GET /session-requests/:id`): the card is stored once and the state moves. Read again
/// whenever the asked session's own row moves — an outcome is announced to both sessions, and the
/// row's `owesReplyTo` loses the request when it closes — and, while it waits, on a slow poll, so a
/// dropped announcement costs latency only. Read-only: the owner does not answer for the session.
///
/// One view for both native clients (`src/ios/project.yml` compiles this folder). Web parity:
/// `SessionRequestStatus` in `SessionMessageCard.tsx`, with every word from OrbitKit's
/// `SessionRequestCopy`.
struct SessionRequestStatusView: View {
    let requestId: String

    @Environment(AppModel.self) private var model
    @Environment(\.l10n) private var l10n
    @State private var request: SessionRequestView?

    /// What moves when the request does: the asked session's row, as the list and the live summaries
    /// keep it.
    private var refreshKey: String {
        let row = request.flatMap { model.session(id: $0.toSessionId) }
        let owed = row?.owesReplyTo?.map(\.requestId).joined(separator: ",") ?? "-"
        return "\(requestId)|\(owed)|\(row?.lastTurnAt ?? "-")"
    }

    var body: some View {
        // Items of the card's grey foot line, no capsule (docs/mocks/session-message-bubble): only the
        // state word that needs the eye is coloured.
        HStack(alignment: .firstTextBaseline, spacing: 0) {
            Text(SessionRequestCopy.statusLine(request, l10n: l10n))
            if let state = request?.state {
                Text(" · ")
                Text(SessionRequestCopy.stateLabel(state, l10n: l10n))
                    .foregroundStyle(tint(state))
            }
        }
        .font(.orbitMeta)
        .foregroundStyle(.tertiary)
        .task(id: refreshKey) { await load() }
        .task(id: requestId) {
            // While it waits, look again now and then: the deadline passing is an event only once
            // the worker has closed it.
            while !Task.isCancelled {
                await VisibilityGate.app.pause(60)   // not while the app cannot be seen
                if Task.isCancelled { break }
                if request?.state == .open || request == nil { await load() }
            }
        }
    }

    private func load() async {
        guard let baseURL = model.baseURL else { return }
        let api = APIClient(baseURL: baseURL, tokenStore: model.tokenStore)
        if let fresh = try? await api.sessionRequest(requestId) { request = fresh }
    }

    private func tint(_ state: SessionRequestState) -> AnyShapeStyle {
        switch state {
        case .open: return AnyShapeStyle(Color.accentColor)
        case .closed(.replied): return AnyShapeStyle(.tertiary)
        case .closed: return AnyShapeStyle(Color.orange)
        }
    }
}

/// The outcomes of this session's own requests, handed back to it — drawn as reply cards rather than
/// as the owner's bubble, because nobody typed the turn: the platform opened it to say what each
/// request came to (contract §4.2). One card per outcome the turn carried, from the snapshot the
/// control plane recorded beside the echo (OrbitKit's `SessionReply`, read out of `sessionReplies`),
/// each naming the session that was asked and opening the request where it sits in that session's
/// transcript. Read-only.
///
/// One view for both native clients. Web parity: `SessionReplyCard.tsx`.
struct SessionReplyCardsView: View {
    @Environment(\.l10n) private var l10n
    let replies: [SessionReply]
    var ts: String?
    var undelivered: Bool = false
    /// Withdraws the reply turn while it is still queued behind the running turn; nil once a runner
    /// has taken it (web parity: the queued tail's `QueuedTurnMeta`).
    var onCancelQueued: (() -> Void)?
    /// A record link or a search hit asked for this turn: a folded reply opens to show it.
    var revealed: Bool = false

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            ForEach(replies, id: \.requestId) { reply in
                SessionReplyCardView(reply: reply, ts: ts, revealed: revealed)
            }
            if undelivered {
                Text(l10n.t(OrbitL10n.Sessions.messageUndelivered)).font(.orbitMeta).foregroundStyle(.orange)
            } else if let onCancelQueued {
                HStack(spacing: 8) {
                    QueuedWord()
                    Button(l10n.t(OrbitL10n.Common.cancel)) { onCancelQueued() }
                        .buttonStyle(.plain)
                        .font(.orbitMeta)
                        .foregroundStyle(.tint)
                        .contentShape(Rectangle())
                }
            }
        }
    }
}

struct SessionReplyCardView: View {
    let reply: SessionReply
    var ts: String?
    /// A record link or a search hit asked for this turn: a folded reply opens to show it.
    var revealed: Bool = false

    @Environment(\.openURL) private var openURL
    @Environment(\.l10n) private var l10n
    @State private var expanded = false
    /// The reply's full height and one line of its font, measured as drawn: a long reply folds as a
    /// long message does (`FoldedProse`, `SessionMessageCard.folds`) — web parity: `SessionReplyCard.tsx`.
    @State private var bodyHeight: CGFloat
    @State private var lineHeight: CGFloat

    init(reply: SessionReply, ts: String? = nil, revealed: Bool = false) {
        self.reply = reply
        self.ts = ts
        self.revealed = revealed
        let cached = reply.replyText.flatMap(FoldedProseHeightCache.lookup)
        _bodyHeight = State(initialValue: cached?.bodyHeight ?? 0)
        _lineHeight = State(initialValue: cached?.lineHeight ?? 0)
    }

    private var words: SessionRequestCopy.Words { SessionRequestCopy.Words(l10n) }
    private var tall: Bool { SessionMessageCard.folds(height: bodyHeight, lineHeight: lineHeight) }
    private var clamped: Bool { tall && !expanded && !revealed }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            head
            Text("\(words.youAsked) \(reply.requestPreview)")
                .font(.orbitMeta).foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
            if let option = reply.replyOption {
                Text("\(words.chose) \(option). \(reply.replyOptionLabel ?? "")")
                    .font(.orbitMeta).foregroundStyle(.secondary)
            }
            if let text = reply.replyText {
                // Only the reply folds: the head, what was asked, the chosen option, the excerpt and
                // the foot stay as they are.
                FoldedProse(bodyHeight: $bodyHeight, lineHeight: $lineHeight, clamped: clamped) {
                    MarkdownView(source: text, base: .body, ink: .primary)
                        .font(.orbitProse)
                        .textSelection(.enabled)
                }
                .environment(\.foldedProseCacheKey, FoldedProseCacheKey(text))
                if tall && !revealed {
                    Button(expanded ? SessionMessageCard.Words(l10n).showLess : SessionMessageCard.Words(l10n).showMore) { expanded.toggle() }
                        .buttonStyle(.plain).font(.orbitLabel).foregroundStyle(.tint)
                }
            }
            if reply.outcome == .undelivered {
                Text(words.neverSeen)
                    .font(.orbitMeta).foregroundStyle(.orange)
            }
            if reply.outcome != .replied, let excerpt = reply.excerpt {
                VStack(alignment: .leading, spacing: 2) {
                    Text(words.lastWords)
                        .font(.orbitMeta).foregroundStyle(.secondary)
                    MarkdownView(source: excerpt, base: .body, ink: .secondary)
                        .font(.orbitProse)
                        .textSelection(.enabled)
                }
                .padding(.leading, 8)
                .overlay(alignment: .leading) {
                    Rectangle().fill(Color.primary.opacity(0.12)).frame(width: 2)
                }
            }
            foot
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 8)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color.primary.opacity(0.04), in: RoundedRectangle(cornerRadius: 8))
        .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(.tint.opacity(0.28), lineWidth: 1))
    }

    /// "Reply from <session title>  Replied" — whose answer, and what it came to.
    private var head: some View {
        HStack(spacing: 6) {
            Image(systemName: "arrowshape.turn.up.left")
                .font(.orbitMeta).foregroundStyle(.tint)
            Text(words.replyFrom)
                .font(.orbitLabel).foregroundStyle(.secondary)
            if let url = SessionRequestCopy.sessionLink(reply) {
                Button {
                    openURL(url)
                } label: {
                    Text(SessionRequestCopy.title(reply, l10n: l10n))
                        .font(.orbitLabel.weight(.semibold))
                        .multilineTextAlignment(.leading)
                }
                .buttonStyle(.plain).foregroundStyle(.tint)
            } else {
                Text(SessionRequestCopy.title(reply, l10n: l10n)).font(.orbitLabel.weight(.semibold))
            }
            Spacer(minLength: 6)
            Text(SessionRequestCopy.outcomeLabel(reply.outcome, l10n: l10n))
                .font(.orbitMeta)
                .foregroundStyle(reply.outcome == .replied ? Color.green : Color.orange)
                .padding(.horizontal, 7).padding(.vertical, 2)
                .overlay(Capsule().strokeBorder((reply.outcome == .replied ? Color.green : Color.orange).opacity(0.45),
                                                lineWidth: 1))
        }
    }

    /// "Handed back by Orbit, not typed by you · 2m ago", and the way back to the request.
    private var foot: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Text(meta).font(.orbitMeta).foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
            if let url = SessionRequestCopy.requestLink(reply) {
                Button(words.openRequest) { openURL(url) }
                    .buttonStyle(.plain).font(.orbitMeta).foregroundStyle(.tint)
            }
        }
    }

    private var meta: String {
        var line = words.notYou
        if let ts, let relative = RelativeTime.format(ts) { line += " · \(l10n.agoWords(relative))" }
        return line
    }
}
