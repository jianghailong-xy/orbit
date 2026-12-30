import SwiftUI
import OrbitKit

/// A turn Orbit opened whose note is a block no dedicated line knows (OrbitKit's `OrbitEvent`), or a
/// turn Orbit wrote in prose (`authoredByOrbit`) such as a sandbox lifecycle notice or an unreachable
/// reply-file wake. Drawn as a compact left-aligned bordered system strip with semantic icon/tone,
/// concise human summary, relative timestamp, and `Details ›` opening structured facts (when recognised)
/// above the folded raw text. Never the reader's own bubble (owner rule 2026-11-16), no anchor for the
/// sticky bar, and never handed back to the composer.
///
/// Web parity: `OrbitEventLine.tsx`, in `OrbitEvent`'s words, which `OrbitEventCopyParityTests` holds
/// to the web's.
struct OrbitEventLineView: View {
    let note: String
    /// Semantic title when parsed (e.g. "Sandbox running"); nil uses `OrbitEvent.title` ("From Orbit").
    var title: String? = nil
    /// What the line names, when it is not the note's blocks (`OrbitEvent.writtenName` / parsed summary).
    var name: String? = nil
    /// Visual tone for the strip's border, surface and mark.
    var tone: OrbitEventTone = .neutral
    /// Semantic kind picking the leading icon.
    var kind: OrbitEventKind = .orbit
    /// Optional structured facts shown cleanly above the folded raw text.
    var facts: [OrbitEventFact] = []
    /// A short tag on the line after its name (`waited 27 s`).
    var badge: String? = nil
    /// How to open a fact's sandbox in the session's Sandboxes: nil for one the session does not list.
    var openSandbox: ((String) -> (() -> Void)?)? = nil
    var ts: String?
    var undelivered: Bool = false
    /// How far a turn written into the running turn has got (`BackgroundWakeCard.steerState`).
    var steerState: String?

    @Environment(\.l10n) private var l10n
    @State private var open = false
    @State private var copiedSandbox: String?
    @State private var showingRaw = false
    @State private var didInitRaw = false

    private var hasFacts: Bool { !facts.isEmpty }

    private var cardShape: RoundedRectangle {
        RoundedRectangle(cornerRadius: 10, style: .continuous)
    }

    private var surfaceFill: Color {
        switch tone {
        case .neutral, .ok: return Color.secondary.opacity(0.08)
        case .warn: return Color.orange.opacity(0.10)
        case .error: return Color.red.opacity(0.09)
        }
    }

    private var borderStroke: Color {
        switch tone {
        case .neutral, .ok: return Color.secondary.opacity(0.22)
        case .warn: return Color.orange.opacity(0.35)
        case .error: return Color.red.opacity(0.35)
        }
    }

    private var accentColor: Color {
        switch tone {
        case .neutral: return Color.secondary
        case .ok: return Color.green
        case .warn: return Color.orange
        case .error: return Color.red
        }
    }

    private var titleColor: Color {
        switch tone {
        case .neutral, .ok: return Color.primary
        case .warn: return Color.orange
        case .error: return Color.red
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            VStack(alignment: .leading, spacing: 0) {
                line
                if open {
                    Divider().overlay(borderStroke.opacity(0.7))
                    fold
                }
            }
            .background(surfaceFill, in: cardShape)
            .overlay {
                cardShape.strokeBorder(borderStroke, lineWidth: 1)
            }
            if undelivered {
                Text(l10n.t(OrbitL10n.Sessions.messageUndelivered))
                    .font(.orbitMeta).foregroundStyle(.orange)
                    .padding(.leading, 12)
            }
            if let steerState {
                Text(steerState)
                    .font(.orbitMeta).foregroundStyle(.secondary)
                    .padding(.leading, 12)
            }
        }
        // Capped at the conversation's card width, like every other card (web `.orbitwake`'s
        // `max-width: var(--chat-card-max)`), so `Details ›` ends where the cards around it do.
        .orbitCardWidth()
        .accessibilityIdentifier("orbit-event-line")
        .onAppear {
            if !didInitRaw {
                showingRaw = !hasFacts
                didInitRaw = true
            }
        }
    }

    private var line: some View {
        ViewThatFits(in: .horizontal) {
            HStack(alignment: .center, spacing: 7) {
                mark
                titleView
                Text("·").foregroundStyle(.tertiary).fixedSize()
                nameText.lineLimit(1).truncationMode(.tail)
                Spacer(minLength: 6)
                badgeView
                closing
            }
            VStack(alignment: .leading, spacing: 3) {
                HStack(alignment: .center, spacing: 7) {
                    mark
                    titleView
                    Spacer(minLength: 6)
                    badgeView
                    closing
                }
                nameText.lineLimit(2).truncationMode(.tail).padding(.leading, 21)
            }
        }
        .font(.orbitLabel)
        .padding(.horizontal, 12).padding(.vertical, 8)
        .contentShape(Rectangle())
        .onTapGesture { withAnimation(.easeOut(duration: 0.15)) { open.toggle() } }
    }

    @ViewBuilder
    private var mark: some View {
        switch kind {
        case .sandbox:
            Image(systemName: "server.rack")
                .font(.orbitMeta)
                .foregroundStyle(accentColor)
                .frame(width: 14)
        case .replyFile:
            Image(systemName: "exclamationmark.triangle")
                .font(.orbitMeta)
                .foregroundStyle(accentColor)
                .frame(width: 14)
        case .orbit:
            Text(OrbitEvent.mark)
                .font(.orbitMeta)
                .foregroundStyle(accentColor)
                .frame(width: 14)
        }
    }

    private var titleView: some View {
        Text(title ?? l10n.t(OrbitL10n.Sessions.transcriptFromOrbit))
            .font(.orbitLabel.weight(.semibold))
            .foregroundStyle(titleColor)
            .lineLimit(1)
            .fixedSize()
    }

    private var nameText: some View {
        Text(name ?? OrbitEvent.name(note, l10n: l10n))
            .font(.orbitLabel)
            .foregroundStyle(Color.secondary)
    }

    /// The wait before a sandbox ran (web `.orbitwake-badge`).
    @ViewBuilder
    private var badgeView: some View {
        if let badge {
            Text(badge)
                .font(.orbitMeta).foregroundStyle(Color.secondary)
                .padding(.horizontal, 6).padding(.vertical, 1)
                .background(Color.secondary.opacity(0.12), in: RoundedRectangle(cornerRadius: 5, style: .continuous))
                .fixedSize()
        }
    }

    @ViewBuilder
    private var closing: some View {
        HStack(spacing: 6) {
            if let ts, let when = RelativeTime.format(ts) {
                Text(l10n.agoWords(when)).font(.orbitMeta).foregroundStyle(Color.secondary).fixedSize()
            }
            Text(l10n.t(OrbitL10n.Sessions.transcriptDetails))
                .font(.orbitMeta).foregroundStyle(Color.secondary).fixedSize()
            Image(systemName: "chevron.right")
                .font(.orbitMeta.weight(.semibold)).foregroundStyle(.tertiary)
                .rotationEffect(.degrees(open ? 90 : 0))
        }
    }

    /// A sandbox's id in a fact: copy it, and open it in the session's Sandboxes when the session lists it.
    @ViewBuilder
    private func sandboxActions(_ id: String) -> some View {
        Button {
            PlatformPasteboard.copyString(id)
            copiedSandbox = id
            Task { @MainActor in
                try? await Task.sleep(for: .seconds(1.5))
                if copiedSandbox == id { copiedSandbox = nil }
            }
        } label: {
            Image(systemName: copiedSandbox == id ? "checkmark" : "doc.on.doc")
                .font(.orbitMeta).foregroundStyle(.secondary)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(l10n.t(copiedSandbox == id ? OrbitL10n.Sessions.transcriptCopied
                                                    : OrbitL10n.Sessions.transcriptCopySandboxId))
        .help(l10n.t(OrbitL10n.Sessions.transcriptCopySandboxId))
        if let reveal = openSandbox?(id) {
            Button(l10n.t(OrbitL10n.Sessions.transcriptOpenInSandboxes), action: reveal)
                .buttonStyle(.plain)
                .font(.orbitMeta)
                .foregroundStyle(.tint)
                .fixedSize()
        }
    }

    /// Structured facts (when recognised) above what the agent read verbatim.
    private var fold: some View {
        VStack(alignment: .leading, spacing: 8) {
            if hasFacts {
                VStack(alignment: .leading, spacing: 4) {
                    ForEach(Array(facts.enumerated()), id: \.offset) { _, fact in
                        HStack(alignment: .firstTextBaseline, spacing: 10) {
                            Text(fact.label)
                                .font(.orbitMeta.weight(.medium))
                                .foregroundStyle(.secondary)
                                .frame(minWidth: 88, alignment: .leading)
                            HStack(alignment: .firstTextBaseline, spacing: 8) {
                                (Text(fact.value).font(fact.mono ? .orbitMono : .orbitMeta).foregroundStyle(.primary)
                                    + Text(fact.detail.map { " \($0)" } ?? "").font(.orbitMeta).foregroundStyle(.secondary))
                                    .textSelection(.enabled)
                                    .fixedSize(horizontal: false, vertical: true)
                                if let id = fact.sandboxId { sandboxActions(id) }
                            }
                            .frame(maxWidth: .infinity, alignment: .leading)
                        }
                    }
                }
            }
            VStack(alignment: .leading, spacing: 4) {
                Button {
                    withAnimation(.easeOut(duration: 0.15)) { showingRaw.toggle() }
                } label: {
                    HStack(spacing: 4) {
                        Image(systemName: "chevron.right")
                            .font(.orbitMeta.weight(.semibold)).foregroundStyle(.tertiary)
                            .rotationEffect(.degrees(showingRaw ? 90 : 0))
                        Text(l10n.t(OrbitL10n.Sessions.transcriptWhatAgentRead))
                            .font(.orbitMeta)
                            .foregroundStyle(.secondary)
                    }
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                if showingRaw {
                    Text(note)
                        .font(.orbitMono)
                        .foregroundStyle(.secondary)
                        .textSelection(.enabled)
                        .fixedSize(horizontal: false, vertical: true)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 10)
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}
