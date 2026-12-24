import SwiftUI
import OrbitKit
#if os(macOS)
import AppKit
import QuartzCore
#endif

/// An agent's `documents_sync` call as its sync's card (board docs/mocks/drive-sync-card): the same live numbers as
/// the Drive popover, kept current after the agent's turn ends, since the sync runs in the background. The card stays
/// open when the sync ends; Hide folds a clean one to one line. The words are `DriveSyncCard`'s.
///
/// Web parity: `src/web/src/components/drive/DriveSyncCard.tsx`.
struct DriveSyncCardView: View {
    let syncID: String
    @Environment(AppModel.self) private var app
    @Environment(\.l10n) private var l10n
    @Environment(\.opensPagesOverConsole) private var overConsole
    @State private var open = true
    @State private var allFailed = false

    private var drive: DriveModel? { app.drive }
    private var sync: DriveSync? { drive?.syncsByID[syncID] }

    var body: some View {
        Group {
            if let sync {
                if DriveSyncCard.folds(sync) && !open {
                    folded(sync)
                } else {
                    card(sync)
                }
            } else {
                Text(DriveSyncCard.pending(l10n)).font(.orbitLabel).foregroundStyle(.secondary)
            }
        }
        .task(id: syncID) { await drive?.watchSync(syncID) }
        .accessibilityIdentifier("drive-sync-card")
    }

    // MARK: folded

    private func folded(_ sync: DriveSync) -> some View {
        let line = DriveSyncCard.foldLine(sync, l10n: l10n)
        return HStack(spacing: 6) {
            Image(systemName: "checkmark").font(.orbitMeta.weight(.bold)).foregroundStyle(.green)
            Button(line.lead) { open = true }.buttonStyle(.plain).font(.orbitLabel)
            folderLink(sync)
            Text(line.rest).font(.orbitLabel).foregroundStyle(.secondary).lineLimit(1)
        }
    }

    // MARK: open

    private func card(_ sync: DriveSync) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            head(sync)
            if sync.status == "FAILED", let error = sync.error {
                Text(error)
                    .font(.orbitLabel).foregroundStyle(.red)
                    .padding(8).frame(maxWidth: .infinity, alignment: .leading)
                    .background(Color.red.opacity(0.08), in: RoundedRectangle(cornerRadius: 6))
            } else {
                summary(sync)
            }
            if !sync.failed.isEmpty { failures(sync) }
        }
        .padding(12)
        .overlay { RoundedRectangle(cornerRadius: 10).stroke(Color.primary.opacity(0.12), lineWidth: 1) }
        .orbitCardWidth()
    }

    private func head(_ sync: DriveSync) -> some View {
        HStack(spacing: 8) {
            icon(DriveSyncCard.icon(sync))
            Text(DriveSyncCard.title(sync, l10n: l10n)).font(.orbitLabel.weight(.semibold)).lineLimit(1)
            Button { openFolder(sync) } label: {
                Text(sync.destPath)
                    .font(.system(.caption, design: .monospaced)).foregroundStyle(Color.accentColor)
                    .padding(.horizontal, 6).padding(.vertical, 1)
                    .background(Color.accentColor.opacity(0.08), in: RoundedRectangle(cornerRadius: 4))
            }
            .buttonStyle(.plain)
            .allowsHitTesting(sync.destEntryId != nil)
            if sync.running {
                Text(DriveSyncCard.background(l10n))
                    .font(.orbitMeta.weight(.semibold)).foregroundStyle(Color.accentColor)
                    .padding(.horizontal, 6).padding(.vertical, 1)
                    .background(Color.accentColor.opacity(0.12), in: RoundedRectangle(cornerRadius: 5))
            }
            Spacer(minLength: 8)
            if sync.destEntryId != nil {
                Button(DriveSyncCard.openFolder(l10n)) { openFolder(sync) }.linkButtonStyle().font(.orbitMeta)
            }
            if DriveSyncCard.folds(sync) {
                Button(DriveSyncCard.hide(l10n)) { open = false }.linkButtonStyle().font(.orbitMeta)
            }
        }
    }

    private func icon(_ kind: DriveSyncCard.Icon) -> some View {
        let (symbol, tint): (String, Color) = switch kind {
        case .running: ("arrow.triangle.2.circlepath", .accentColor)
        case .ok: ("checkmark", .green)
        case .stopped: ("stop.fill", .secondary)
        case .bad: ("exclamationmark", .red)
        }
        return Image(systemName: symbol)
            .font(.orbitMeta.weight(.bold)).foregroundStyle(tint)
            .frame(width: 22, height: 22)
            .background(tint.opacity(0.14), in: RoundedRectangle(cornerRadius: 6))
    }

    private func summary(_ sync: DriveSync) -> some View {
        let stats = DriveSyncCard.stats(sync, rate: drive?.syncRates[sync.id], l10n: l10n)
        return VStack(alignment: .leading, spacing: 5) {
            if sync.status == "CHECKING" {
                SyncBar(fraction: nil, tint: .accentColor)
            } else {
                SyncBar(fraction: barValue(sync),
                        tint: sync.status == "STOPPED" ? .gray : sync.running ? .accentColor : .green)
            }
            HStack(spacing: 0) {
                Text(stats.lead).fontWeight(.semibold)
                Text(stats.rest).foregroundStyle(.secondary)
                Spacer(minLength: 8)
                if let right = stats.right { Text(right).foregroundStyle(.secondary) }
            }
            .font(.orbitMeta).monospacedDigit().lineLimit(1)
            if let current = DriveSyncCard.current(sync) {
                Text(current)
                    .font(.system(.caption2, design: .monospaced)).foregroundStyle(.secondary)
                    .lineLimit(1).truncationMode(.middle)
            }
            let meta = DriveSyncCard.meta(sync, l10n: l10n)
            if !meta.isEmpty {
                Text(meta.joined(separator: "   ")).font(.orbitMeta).foregroundStyle(.tertiary)
            }
        }
    }

    private func barValue(_ sync: DriveSync) -> Double {
        if DriveSyncCard.folds(sync) || (!sync.running && sync.status != "STOPPED") { return 1 }
        return DriveLogic.syncFraction(sync) ?? 0
    }

    private func failures(_ sync: DriveSync) -> some View {
        let shown = allFailed ? sync.failed : Array(sync.failed.prefix(DriveSyncCard.failedShown))
        return VStack(alignment: .leading, spacing: 4) {
            Divider()
            ForEach(shown, id: \.self) { failure in
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Text("✕").foregroundStyle(.red)
                    Text(failure.path).lineLimit(1).truncationMode(.middle)
                    Spacer(minLength: 8)
                    Text(failure.error).foregroundStyle(.red).lineLimit(2)
                }
                .font(.orbitMeta)
            }
            if !allFailed && sync.failed.count > shown.count {
                Button(DriveSyncCard.showAll(sync, l10n: l10n)) { allFailed = true }.linkButtonStyle().font(.orbitMeta)
            } else if let more = DriveLogic.syncMoreFailures(sync, l10n: l10n) {
                Text(more).font(.orbitMeta).foregroundStyle(.secondary)
            }
        }
    }

    private func folderLink(_ sync: DriveSync) -> some View {
        Button(sync.destPath) { openFolder(sync) }
            .linkButtonStyle().font(.orbitLabel)
            .disabled(sync.destEntryId == nil)
    }

    /// The destination in Drive; in a phone's conversation its page is pushed over it, so back returns here.
    private func openFolder(_ sync: DriveSync) {
        guard let id = sync.destEntryId else { return }
        app.openDriveFolder(id, name: DriveLogic.folderLabel(sync.destPath), overConsole: overConsole)
    }
}

/// The card's bar, drawn rather than a `ProgressView`, whose linear style goes grey in a window that is not key: the
/// accent while it runs, green once it ended, grey when stopped (the web card's `drive-xfer-bar`). With no fraction it
/// is the sweeping segment of a sync still counting files.
private struct SyncBar: View {
    let fraction: Double?
    let tint: Color
    #if !os(macOS)
    private let frameInterval: Double = 1.0 / 30.0
    #endif
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.liveRowCues) private var liveRowCues
    @Environment(\.l10n) private var l10n

    var body: some View {
        GeometryReader { geometry in
            ZStack(alignment: .leading) {
                Capsule().fill(Color.primary.opacity(0.08))
                if let fraction {
                    Capsule().fill(tint).frame(width: geometry.size.width * min(1, max(0, fraction)))
                } else if reduceMotion || !liveRowCues {
                    Capsule().fill(tint.opacity(0.8))
                        .frame(width: geometry.size.width * 0.3)
                        .offset(x: geometry.size.width * 0.35)
                } else {
                    #if os(macOS)
                    MacIndeterminateBarView(tint: tint, period: 1.4)
                    #else
                    TimelineView(.animation(minimumInterval: frameInterval)) { context in
                        let phase = context.date.timeIntervalSinceReferenceDate.truncatingRemainder(dividingBy: 1.4) / 1.4
                        Capsule().fill(tint.opacity(0.8))
                            .frame(width: geometry.size.width * 0.3)
                            .offset(x: geometry.size.width * (phase * 1.3 - 0.3))
                    }
                    #endif
                }
            }
            .clipShape(Capsule())
        }
        .frame(height: 5)
        .accessibilityElement()
        .accessibilityLabel(fraction == nil ? l10n.t(OrbitL10n.Drive.syncCheckingLabel) : l10n.t(OrbitL10n.Drive.syncSyncedLabel))
        .accessibilityValue(fraction.map { l10n.t(OrbitL10n.Drive.percentAria, ["percent": .number(Int(($0 * 100).rounded()))]) } ?? "")
    }
}

#if os(macOS)
private struct MacIndeterminateBarView: NSViewRepresentable {
    let tint: Color
    let period: Double

    func makeNSView(context: Context) -> BarNSView {
        BarNSView(tint: tint, period: period)
    }

    func updateNSView(_ view: BarNSView, context: Context) {
        view.update(tint: tint, period: period)
    }

    final class BarNSView: NSView {
        private let bar = CALayer()
        private var currentTint: Color
        private var currentNSColor: NSColor
        private var period: Double
        private var lastWidth: CGFloat = 0

        init(tint: Color, period: Double) {
            self.currentTint = tint
            self.currentNSColor = NSColor(tint.opacity(0.8))
            self.period = period
            super.init(frame: .zero)
            wantsLayer = true
            layer?.masksToBounds = true
            layer?.addSublayer(bar)
            applyColor()
        }

        @available(*, unavailable)
        required init?(coder: NSCoder) { fatalError() }

        override func layout() {
            super.layout()
            let width = bounds.width
            let height = bounds.height
            guard width > 0, height > 0 else { return }
            let barWidth = width * 0.3
            CATransaction.begin()
            CATransaction.setDisableActions(true)
            bar.bounds = CGRect(x: 0, y: 0, width: barWidth, height: height)
            bar.cornerRadius = height / 2
            bar.position = CGPoint(x: -barWidth / 2, y: height / 2)
            CATransaction.commit()
            if abs(width - lastWidth) > 0.5 || bar.animation(forKey: "sweep") == nil {
                lastWidth = width
                bar.removeAnimation(forKey: "sweep")
                let anim = CABasicAnimation(keyPath: "position.x")
                anim.fromValue = -barWidth / 2
                anim.toValue = width + barWidth / 2
                anim.duration = period
                anim.repeatCount = .infinity
                anim.isRemovedOnCompletion = false
                bar.add(anim, forKey: "sweep")
            }
        }

        override func viewDidChangeEffectiveAppearance() {
            super.viewDidChangeEffectiveAppearance()
            applyColor()
        }

        func update(tint: Color, period: Double) {
            if tint != currentTint {
                currentTint = tint
                currentNSColor = NSColor(tint.opacity(0.8))
                applyColor()
            }
            if period != self.period {
                self.period = period
                lastWidth = 0
                needsLayout = true
            }
        }

        private func applyColor() {
            effectiveAppearance.performAsCurrentDrawingAppearance {
                CATransaction.begin()
                CATransaction.setDisableActions(true)
                self.bar.backgroundColor = self.currentNSColor.cgColor
                CATransaction.commit()
            }
        }
    }
}
#endif
