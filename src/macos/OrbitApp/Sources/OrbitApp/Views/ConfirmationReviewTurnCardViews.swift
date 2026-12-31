import SwiftUI
import OrbitKit

/// The three turns a confirmation review puts into a conversation, drawn as the cards they are rather
/// than as the reader's own bubble (docs/owner-confirmation-review-contract.md §2 D7, §8 B6) — web's
/// `ConfirmationReviewTurnCards.tsx`. Nobody typed these turns: their words are written for the agent.
///
///  - In the REVIEWER's conversation, `Review requested`: which task's report it is asked to review,
///    by when, and the way onto the run that reported (`Open task session`).
///  - In the RUN's conversation, `Sent back by the reviewer`: who sent the report back, why, and each
///    problem — the reviewer's words under the reviewer's name, never the owner's.
///  - In the REVIEWER's conversation again, `You confirmed`: the owner's answers to the reviewer's
///    questions, handed to it once the owner confirmed (§7 Q5). The block the agent read folds away.
///
/// Built like `ProjectStartedCardView`, which sits in the same place for the same reason.
struct ReviewRequestedCardView: View {
    let card: ConfirmationReviewRequestCard
    var ts: String?
    var undelivered: Bool = false
    /// Withdraws the turn while it is still queued; nil once a runner has taken it.
    var onCancelQueued: (() -> Void)?

    @Environment(\.openURL) private var openURL

    private var queued: Bool { onCancelQueued != nil }
    private var tone: Color { .accentColor }

    @Environment(\.l10n) private var l10n

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 6) {
                Image(systemName: "checklist")
                    .font(.orbitMeta).foregroundStyle(tone)
                Text(OwnerConfirmations.Words(l10n).reviewRequested)
                    .font(.orbitLabel.weight(.semibold)).foregroundStyle(tone)
                    .lineLimit(1)
                Spacer(minLength: 6)
            }
            if let url = ConfirmationReviewTurnLinks.task(card.taskId) {
                Button { openURL(url) } label: {
                    Text(card.title)
                        .font(.orbitProse.weight(.semibold))
                        .multilineTextAlignment(.leading)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
                .buttonStyle(.plain).foregroundStyle(.tint)
            } else {
                Text(card.title)
                    .font(.orbitProse.weight(.semibold))
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            if let dueAt = card.dueAt, let due = OwnerConfirmations.receiptTime(dueAt) {
                Text(OwnerConfirmations.reviewDue(due, l10n: l10n))
                    .font(.orbitSubtext).foregroundStyle(.secondary)
            }
            if let url = ConfirmationReviewTurnLinks.session(card.runSessionId) {
                Button { openURL(url) } label: {
                    Text(OwnerConfirmations.Words(l10n).openTaskSession)
                }
                .buttonStyle(.bordered)
                .controlSize(.small)
            }
            if undelivered {
                Text(SessionMessageCard.undelivered)
                    .font(.orbitMeta).foregroundStyle(.orange)
            }
            if let onCancelQueued { ReviewTurnQueuedFoot(cancel: onCancelQueued) }
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 8)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(tone.opacity(0.08), in: RoundedRectangle(cornerRadius: 8))
        .overlay(
            RoundedRectangle(cornerRadius: 8).strokeBorder(
                tone.opacity(0.30),
                style: StrokeStyle(lineWidth: 1, dash: queued ? [4, 3] : []))
        )
        .orbitCardWidth()
    }
}

struct SentBackByReviewerCardView: View {
    let card: ConfirmationReturnCard
    var ts: String?
    var undelivered: Bool = false
    var onCancelQueued: (() -> Void)?

    @Environment(\.openURL) private var openURL

    private var queued: Bool { onCancelQueued != nil }
    /// Something is wrong with the work: the amber of a thing to fix, not the brand of a notice.
    private var tone: Color { .orange }

    @Environment(\.l10n) private var l10n

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 6) {
                Image(systemName: "arrow.uturn.backward")
                    .font(.orbitMeta).foregroundStyle(tone)
                Text(OwnerConfirmations.Words(l10n).sentBackByReviewer)
                    .font(.orbitLabel.weight(.semibold)).foregroundStyle(tone)
                    .lineLimit(1)
                Spacer(minLength: 6)
                if let ts, let time = OwnerConfirmations.receiptTime(ts) {
                    Text(time).font(.orbitMeta).foregroundStyle(.secondary)
                }
            }
            let reviewer = OwnerConfirmations.reviewerName(card.reviewerTitle, l10n: l10n)
            if let url = ConfirmationReviewTurnLinks.session(card.reviewerSessionId) {
                Button { openURL(url) } label: {
                    Text(reviewer)
                        .font(.orbitProse.weight(.semibold))
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
                .buttonStyle(.plain).foregroundStyle(.tint)
            } else {
                Text(reviewer)
                    .font(.orbitProse.weight(.semibold))
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            if !card.reason.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                Text("“\(card.reason)”")
                    .font(.orbitProse)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            ForEach(Array(card.problems.enumerated()), id: \.offset) { _, problem in
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Text(OwnerConfirmations.Words(l10n).reviewProblem)
                        .font(.orbitLabel).foregroundStyle(tone)
                        .frame(width: 64, alignment: .leading)
                    Text(problem.text)
                        .font(.orbitSubtext)
                        .fixedSize(horizontal: false, vertical: true)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
            }
            if undelivered {
                Text(SessionMessageCard.undelivered)
                    .font(.orbitMeta).foregroundStyle(.orange)
            }
            if let onCancelQueued { ReviewTurnQueuedFoot(cancel: onCancelQueued) }
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 8)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(tone.opacity(0.08), in: RoundedRectangle(cornerRadius: 8))
        .overlay(
            RoundedRectangle(cornerRadius: 8).strokeBorder(
                tone.opacity(0.30),
                style: StrokeStyle(lineWidth: 1, dash: queued ? [4, 3] : []))
        )
        .orbitCardWidth()
    }
}

struct YouConfirmedCardView: View {
    let card: ConfirmationAnswersCard
    /// The block the reviewer was handed — the turn's own words, folded at the foot.
    let text: String
    var undelivered: Bool = false
    var onCancelQueued: (() -> Void)?

    @Environment(\.openURL) private var openURL
    @State private var showingRaw = false

    private var queued: Bool { onCancelQueued != nil }
    /// The owner confirmed the work: the green of a thing done.
    private var tone: Color { .green }

    @Environment(\.l10n) private var l10n
    @Environment(AppModel.self) private var app: AppModel?

    /// Who confirmed it, nil where the reader did.
    private var name: String? { app?.teamReader?.decidedBy(card.decidedById, l10n: l10n) }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 6) {
                Image(systemName: "checkmark.circle.fill")
                    .font(.orbitMeta).foregroundStyle(tone)
                Text(OwnerConfirmations.Words(l10n).confirmed(by: name))
                    .font(.orbitLabel.weight(.semibold)).foregroundStyle(tone)
                    .lineLimit(1)
                Spacer(minLength: 6)
                if let time = OwnerConfirmations.receiptTime(card.decidedAt) {
                    Text(time).font(.orbitMeta).foregroundStyle(.secondary)
                }
            }
            if let url = ConfirmationReviewTurnLinks.task(card.taskId) {
                Button { openURL(url) } label: {
                    Text(card.title)
                        .font(.orbitProse.weight(.semibold))
                        .multilineTextAlignment(.leading)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
                .buttonStyle(.plain).foregroundStyle(.tint)
            } else {
                Text(card.title)
                    .font(.orbitProse.weight(.semibold))
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            Text(OwnerConfirmations.Words(l10n).answersSentToReviewer(by: name))
                .font(.orbitMeta).foregroundStyle(.secondary)
            ForEach(Array(card.answers.enumerated()), id: \.offset) { _, answer in
                VStack(alignment: .leading, spacing: 1) {
                    Text(answer.question)
                        .font(.orbitSubtext).foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                    Text(answer.shown)
                        .font(.orbitSubtext.weight(.semibold))
                        .fixedSize(horizontal: false, vertical: true)
                    if answer.notShown {
                        Text(OwnerConfirmations.Words(l10n).answerNotShown(to: name))
                            .font(.orbitMeta).foregroundStyle(.orange)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            if undelivered {
                Text(SessionMessageCard.undelivered)
                    .font(.orbitMeta).foregroundStyle(.orange)
            }
            if !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                DisclosureGroup(isExpanded: $showingRaw) {
                    Text(text)
                        .font(.orbitMono)
                        .foregroundStyle(.secondary)
                        .textSelection(.enabled)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.top, 4)
                } label: {
                    Text(OwnerConfirmations.Words(l10n).reviewerWasTold)
                        .font(.orbitMeta)
                        .foregroundStyle(.secondary)
                }
            }
            if let onCancelQueued { ReviewTurnQueuedFoot(cancel: onCancelQueued) }
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 8)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(tone.opacity(0.08), in: RoundedRectangle(cornerRadius: 8))
        .overlay(
            RoundedRectangle(cornerRadius: 8).strokeBorder(
                tone.opacity(0.30),
                style: StrokeStyle(lineWidth: 1, dash: queued ? [4, 3] : []))
        )
        .orbitCardWidth()
    }
}

/// The queue's own line at a card's foot, in the words a queued message already uses.
struct ReviewTurnQueuedFoot: View {
    let cancel: () -> Void

    @Environment(\.l10n) private var l10n

    var body: some View {
        HStack(spacing: 8) {
            QueuedWord()
            Button(l10n.t(OrbitL10n.Common.cancel)) { cancel() }
                .buttonStyle(.plain)
                .font(.orbitMeta)
                .foregroundStyle(.tint)
                .contentShape(Rectangle())
        }
    }
}
