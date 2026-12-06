import SwiftUI
import OrbitKit

/// A scheduled run's opening turn, drawn as the run it starts — instead of the control plane's
/// `<scheduled-run>` block and the schedule's prompt in the account owner's own bubble, several
/// screens long on a phone (board docs/mocks/scheduled-run-opening-card).
///
/// The turn is written for the AGENT. What a person reading the run wants is which run it is, what
/// they asked for, what carries over from the runs before — the last result, the keys already
/// reported, the last run's note — and the prompt, folded. The protocol sentences are not drawn;
/// the turn is one disclosure away at the foot, verbatim. A run its condition fired says what fired
/// it first.
///
/// Built in the card language of `TaskStartCardView` (a glyph and a name, raised rows, the words
/// the agent read folded at the bottom), with every word from OrbitKit's `ScheduledRunCardCopy`,
/// which `ScheduledRunCopyParityTests` holds to the web's (`ScheduledRunCard.tsx`).
struct ScheduledRunCardView: View {
    let card: ScheduledRunCard
    /// The turn the agent was handed, verbatim — the record this card is drawn from.
    let text: String
    var ts: String?
    var undelivered: Bool = false
    /// Withdraws the turn while it is still queued; nil once a runner has taken it.
    var onCancelQueued: (() -> Void)?

    @Environment(AppModel.self) private var app: AppModel?
    @State private var showingDetails: Bool
    @State private var showingRaw = false
    /// Three lines of the prompt, folded (see `TaskStartCardView`'s fold).
    @ScaledMetric(relativeTo: .body) private var foldHeight: CGFloat = ScheduledRunCardView.baseFoldHeight

    init(card: ScheduledRunCard, text: String, ts: String? = nil, undelivered: Bool = false,
         onCancelQueued: (() -> Void)? = nil, detailsOpen: Bool = false, rawOpen: Bool = false) {
        self.card = card
        self.text = text
        self.ts = ts
        self.undelivered = undelivered
        self.onCancelQueued = onCancelQueued
        _showingDetails = State(initialValue: detailsOpen)
        _showingRaw = State(initialValue: rawOpen)
    }

    #if os(iOS)
    private static let baseFoldHeight: CGFloat = 70
    #else
    private static let baseFoldHeight: CGFloat = 56
    #endif

    private var open: Bool { showingDetails }
    private var queued: Bool { onCancelQueued != nil }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            head
            Text(card.title)
                .font(.orbitProse.weight(.semibold))
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
            if !card.intent.isEmpty {
                (Text(ScheduledRunCardCopy.asked + ": ").foregroundStyle(.secondary)
                    + Text("“\(card.intent)”"))
                    .font(.orbitSubtext)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            facts
            if !card.prompt.isEmpty {
                VStack(alignment: .leading, spacing: 2) {
                    Text(ScheduledRunCardCopy.prompt)
                        .font(.orbitLabel.weight(.semibold)).foregroundStyle(.secondary)
                    promptView
                }
                .padding(.top, 4)
            }
            links
            Text(ScheduledRunCardCopy.meta(card, ts: ts))
                .font(.orbitMeta).foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
            if undelivered {
                // Amber, not red: the turn was handed to a session that has not confirmed it.
                Text(ScheduledRunCardCopy.undelivered)
                    .font(.orbitMeta).foregroundStyle(.orange)
            }
            raw
            if let onCancelQueued { queuedFoot(onCancelQueued) }
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 8)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(.tint.opacity(0.06), in: RoundedRectangle(cornerRadius: 8))
        // Dashed while it is still queued, as the control plane's other cards are.
        .overlay(
            RoundedRectangle(cornerRadius: 8).strokeBorder(
                .tint.opacity(0.28),
                style: StrokeStyle(lineWidth: 1, dash: queued ? [4, 3] : []))
        )
        .orbitCardWidth()
    }

    /// "🗓 Scheduled run started · Run 12" — what this turn is, before what it is about.
    private var head: some View {
        HStack(spacing: 6) {
            Image(systemName: "calendar")
                .font(.orbitMeta).foregroundStyle(.tint)
            Text(ScheduledRunCardCopy.heading(card))
                .font(.orbitLabel.weight(.semibold)).foregroundStyle(.tint)
                .lineLimit(1)
            Spacer(minLength: 6)
            Text(ScheduledRunCardCopy.run(card.runNumber))
                .font(.orbitMeta).foregroundStyle(.secondary)
                .lineLimit(1)
                .padding(.horizontal, 7).padding(.vertical, 2)
                .background(Color.primary.opacity(0.05), in: Capsule())
                .overlay(Capsule().strokeBorder(.tint.opacity(0.35), lineWidth: 1))
        }
    }

    /// What carries over from the runs before, raised: what fired it when it was fired, the last
    /// run, the keys already reported — the newest three while folded, each with its first-reported
    /// date once open — and the last run's note, folded to three lines.
    ///
    /// Rows, not a Grid: a Grid sizes its columns to its cells' ideal widths and reports that ideal
    /// even when it exceeds what the screen offers, and the flexible frames up the card pass it on —
    /// on a phone the whole card ended up wider than the screen (the "Run N" chip cut off at the
    /// edge). A label at its ideal width beside a value that takes what is left never does that.
    private var facts: some View {
        VStack(alignment: .leading, spacing: 5) {
            if let firing = card.firing {
                row(ScheduledRunCardCopy.firedBecause) {
                    Text(ScheduledRunCardCopy.firingLine(firing))
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            row(ScheduledRunCardCopy.lastRun) {
                Text(ScheduledRunCardCopy.lastRunLine(card))
                    .fixedSize(horizontal: false, vertical: true)
            }
            row(ScheduledRunCardCopy.reported) {
                keysValue
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            if let note = card.note, !note.isEmpty {
                row(ScheduledRunCardCopy.note) {
                    Text(note)
                        .lineLimit(open ? nil : 3)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
        }
        .font(.orbitSubtext)
        .padding(.horizontal, 10).padding(.vertical, 8)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color.primary.opacity(0.05), in: RoundedRectangle(cornerRadius: 6))
    }

    /// One facts row: the label at its own width, the value in what is left.
    private func row<Content: View>(_ label: String,
                                    @ViewBuilder _ value: () -> Content) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 14) {
            Text(label)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: true, vertical: false)
            value()
                .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    /// The keys already reported: while folded, one wrapping Text of highlighted mono segments — it
    /// wraps between keys and can never force the card wider than the screen, the way loose chip
    /// views measured at their ideal widths could. Once open, one row per key with its
    /// first-reported date beside it: a pair the narrowest phone cannot split, which an inline
    /// "key date" always could (the web keeps them in one chip). Then "+N more".
    @ViewBuilder
    private var keysValue: some View {
        let keys = ScheduledRunCardCopy.keys(card, open: open)
        if keys.shown.isEmpty && card.reportedMore == 0 {
            Text(ScheduledRunCardCopy.nothingReported)
                .foregroundStyle(.secondary)
        } else if open {
            VStack(alignment: .leading, spacing: 3) {
                ForEach(keys.shown, id: \.key) { key in
                    HStack(alignment: .firstTextBaseline, spacing: 6) {
                        Text(key.key)
                            .font(.orbitMeta.monospaced())
                            .lineLimit(1)
                            .padding(.horizontal, 5).padding(.vertical, 1)
                            .background(Color.primary.opacity(0.08), in: RoundedRectangle(cornerRadius: 4))
                        Text(key.firstReported.map { ScheduledRunCardCopy.day($0) }
                                ?? ScheduledRunCardCopy.baseline)
                            .font(.orbitMeta)
                            .foregroundStyle(.secondary)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
                if keys.hidden > 0 {
                    Text(ScheduledRunCardCopy.more(keys.hidden))
                        .font(.orbitMeta)
                        .foregroundStyle(.secondary)
                }
            }
        } else {
            foldedKeysText(keys.shown, hidden: keys.hidden)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    /// The folded keys as one wrapping Text of highlighted mono segments, then "+N more".
    private func foldedKeysText(_ shown: [ScheduledRunCard.ReportedKey], hidden: Int) -> Text {
        var text = Text("")
        for (index, key) in shown.enumerated() {
            if index > 0 { text = text + Text("  ") }
            var chip = AttributedString(key.key)
            chip.swiftUI.font = .orbitMeta.monospaced()
            chip.swiftUI.backgroundColor = Color.primary.opacity(0.08)
            text = text + Text(chip)
        }
        if hidden > 0 {
            text = text + Text("  ")
                + Text(ScheduledRunCardCopy.more(hidden))
                    .font(.orbitMeta)
                    .foregroundStyle(.secondary)
        }
        return text
    }

    /// The schedule's prompt, folded to three lines until Show details — faded out rather than cut,
    /// as `TaskStartCardView` folds a description.
    @ViewBuilder
    private var promptView: some View {
        let prose = MarkdownView(source: card.prompt, base: .body, ink: .primary)
            .font(.orbitProse)
            .textSelection(.enabled)
        if open {
            prose
        } else {
            prose
                .frame(maxHeight: foldHeight, alignment: .top)
                .clipped()
                .mask {
                    LinearGradient(stops: [.init(color: .black, location: 0),
                                           .init(color: .black, location: 0.7),
                                           .init(color: .clear, location: 1)],
                                   startPoint: .top, endPoint: .bottom)
                }
        }
    }

    /// Show details on the left, and the schedule's own page on the right when the card names one.
    /// Opened and shut instantly, for the reason `TaskStartCardView`'s links are.
    private var links: some View {
        HStack(spacing: 12) {
            Button {
                showingDetails.toggle()
            } label: {
                HStack(spacing: 4) {
                    Text(showingDetails ? ScheduledRunCardCopy.hideDetails : ScheduledRunCardCopy.showDetails)
                    Image(systemName: showingDetails ? "chevron.up" : "chevron.down")
                        .font(.orbitMeta)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain).font(.orbitLabel).foregroundStyle(.tint)
            Spacer(minLength: 0)
            if let scheduleId = card.scheduleId {
                Button(ScheduledRunCardCopy.openSchedule) { app?.openSchedule(scheduleId) }
                    .buttonStyle(.plain).font(.orbitLabel).foregroundStyle(.tint)
            }
        }
        .animation(nil, value: showingDetails)
    }

    /// The turn the agent was handed, exactly as it read it — one tap away and folded by default.
    private var raw: some View {
        DisclosureGroup(isExpanded: $showingRaw) {
            Text(text)
                .font(.orbitMono)
                .foregroundStyle(.secondary)
                .textSelection(.enabled)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.top, 4)
        } label: {
            Text(ScheduledRunCardCopy.raw)
                .font(.orbitMeta)
                .foregroundStyle(.secondary)
        }
    }

    /// The queue's own line at the card's foot, in the words a queued message already uses.
    private func queuedFoot(_ cancel: @escaping () -> Void) -> some View {
        HStack(spacing: 8) {
            QueuedWord()
            Button("Cancel") { cancel() }
                .buttonStyle(.plain)
                .font(.orbitMeta)
                .foregroundStyle(.tint)
                .contentShape(Rectangle())
        }
    }
}
