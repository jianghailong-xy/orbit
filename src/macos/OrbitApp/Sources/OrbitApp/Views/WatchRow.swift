import SwiftUI
import OrbitKit

/// One watch as a task's Followed by row: what it's doing and for what, then how fresh that is — or,
/// once it ended, what its delivery did. A reason it needs attention takes that last line, in orange.
struct WatchRow: View {
    @Environment(\.l10n) private var l10n
    @Environment(AppModel.self) private var model
    let watch: Watch
    let now: Date

    var body: some View {
        let attention = WatchProjection.attention(for: watch, now: now)
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            Image(systemName: symbol)
                .font(.orbitGlyph)
                .foregroundStyle(attention.isEmpty ? tint : Color.orange)
                .frame(width: 20)
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 6) {
                    Text(WatchProjection.headline(for: watch, l10n: l10n)).lineLimit(1)
                    if WatchStateMachine.isLive(watch.state) {
                        Text(WatchProjection.progress(for: watch, l10n: l10n))
                            .font(.orbitListSubtitle)
                            .foregroundStyle(.secondary)
                            .lineLimit(1)
                    }
                }
                Text(WatchProjection.condition(watch.predicate, targetCount: WatchProgress(watch.targets).live, l10n: l10n))
                    .font(.orbitListSubtitle)
                    .foregroundStyle(.secondary)
                    .lineLimit(2)
                Text(attention.first?.text ?? footnote)
                    .font(.orbitMeta)
                    .foregroundStyle(attention.isEmpty ? Color.secondary : Color.orange)
                    .lineLimit(2)
            }
        }
        .padding(.vertical, 3)
    }

    /// What happens when it holds, then a live watch's freshness or deadline, or what an ended one did.
    private var footnote: String {
        let action = WatchProjection.action(for: watch, observerTitle: observerTitle, l10n: l10n)
        let tail: String?
        switch watch.state {
        case .active: tail = WatchProjection.lastEvaluated(for: watch, now: now, l10n: l10n)
        case .paused: tail = WatchProjection.deadline(for: watch, now: now, l10n: l10n)
        default: tail = WatchProjection.deliveryStatus(for: watch, l10n: l10n) ?? RelativeTime.format(watch.updatedAt, now: now).map(l10n.agoWords)
        }
        guard let tail else { return action }
        return "\(action) · \(tail)"
    }

    private var observerTitle: String? {
        guard let id = watch.observerSessionId else { return nil }
        return model.session(id: id)?.title
    }

    private var symbol: String {
        switch watch.state {
        case .active, .unknown: return "eye"
        case .paused: return "pause.circle"
        case .matched: return "checkmark.circle"
        case .expired: return "clock.badge.xmark"
        case .cancelled: return "stop.circle"
        case .revoked: return "lock.slash"
        case .unresolvable: return "questionmark.circle"
        }
    }

    private var tint: Color {
        switch watch.state {
        case .active: return .accentColor
        case .matched: return .green
        default: return .secondary
        }
    }
}
