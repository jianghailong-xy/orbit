import OrbitKit
import SwiftUI

/// The header's badge of a session opened from Feishu or DingTalk (docs/mocks/session-chat-origin; the web's
/// `.session-chat-badge`): `Feishu · Release crew`.
struct SessionChatBadgeView: View {
    let badge: String

    var body: some View {
        Text(badge)
            .font(.orbitMeta)
            .foregroundStyle(.secondary)
            .lineLimit(1)
            .truncationMode(.tail)
            .padding(.horizontal, 8)
            .padding(.vertical, 2)
            .background(.secondary.opacity(0.08), in: Capsule())
            .overlay(Capsule().strokeBorder(.secondary.opacity(0.25), lineWidth: 1))
            .frame(maxWidth: 240, alignment: .leading)
            .fixedSize(horizontal: true, vertical: false)
            .accessibilityIdentifier("session-chat-badge")
    }
}

/// Above the message box while other people are sent the next answer too (the web's `SessionAnswersTo`), its name in bold.
struct SessionAnswersToLine: View {
    @Environment(\.l10n) private var l10n
    let place: SessionChatPlace

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            Image(systemName: "arrow.up.right").accessibilityHidden(true)
            Text(line)
        }
        .font(.orbitLabel)
        .foregroundStyle(.secondary)
        .fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.bottom, .composerBandGap)
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("session-answers-to")
    }

    private var line: AttributedString {
        var line = AttributedString(SessionChat.answersToLine(place, l10n: l10n))
        if let name = place.name, let range = line.range(of: name, options: .backwards) {
            line[range].font = .orbitLabel.weight(.semibold)
            line[range].foregroundColor = .primary
        }
        return line
    }
}
