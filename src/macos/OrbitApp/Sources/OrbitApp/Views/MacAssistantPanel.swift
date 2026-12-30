#if os(macOS)
import OrbitKit
import SwiftUI

/// ✦ at the sidebar's foot, beside the account and under it in the icon rail (web `.tp-guide`): opens the assistant at
/// the window's right, and closes it.
struct AssistantEntrance: View {
    @Environment(AppModel.self) private var model
    @Environment(\.l10n) private var l10n
    let collapsed: Bool
    @State private var hovering = false

    private var label: String {
        let unread = HelpAskLogic.unreadCount(model.assistant?.panel.unread ?? [])
        return unread == 0 ? l10n.t(OrbitL10n.Common.guideTitle)
            : l10n.t(OrbitL10n.Common.guideTitleUnread, ["count": .number(unread)])
    }

    var body: some View {
        let open = model.macAssistantOpen
        let unread = model.assistant?.panel.unread.isEmpty == false
        let shape = RoundedRectangle(cornerRadius: OrbitTextScale.points(9), style: .continuous)
        Button { model.toggleMacAssistant() } label: {
            AssistantMark(side: OrbitTextScale.points(26))
                .frame(width: OrbitTextScale.points(40), height: OrbitTextScale.points(40))
                .background(shape.fill(hovering || open ? AssistantTint.hover : Color.clear))
                .overlay { if open { shape.strokeBorder(AssistantTint.border) } }
                .overlay(alignment: .topTrailing) {
                    if unread { AssistantUnreadDot().padding(OrbitTextScale.points(4)) }
                }
                .contentShape(shape)
        }
        .buttonStyle(.plain)
        .onHover { hovering = $0 }
        .orbitTooltip(label, side: collapsed ? .trailing : .top)
        .accessibilityLabel(label)
        .accessibilityAddTraits(open ? .isSelected : [])
        .accessibilityIdentifier("assistant-entrance")
        .task {
            await model.assistant?.panel.loadUnread()
            await ViewPoll.run(model, every: 300) { await model.assistant?.panel.loadUnread() }
        }
    }
}

/// The assistant in the Mac's right-hand column: its head, in the session header's glyphs, over the shared body.
struct MacAssistantPanel: View {
    @Environment(AppModel.self) private var model
    @Environment(\.l10n) private var l10n
    let store: AssistantStore

    var body: some View {
        let panel = store.panel
        VStack(spacing: 0) {
            HStack(spacing: 6) {
                AssistantMark()
                Text(l10n.t(OrbitL10n.Common.guideTitle))
                    .font(.orbitProse.weight(.semibold))
                    .foregroundStyle(OrbitTokens.Palette.text1)
                    .lineLimit(1)
                    .accessibilityAddTraits(.isHeader)
                Spacer(minLength: 8)
                AssistantHeadButton(glyph: .new, label: l10n.t(OrbitL10n.Common.guideNewConversation)) { store.newConversation() }
                AssistantHeadButton(glyph: .history, label: historyLabel, on: panel.showsHistory, unread: !panel.unread.isEmpty) {
                    Task { await panel.showHistory(!panel.showsHistory) }
                }
                AssistantHeadButton(glyph: .close, label: l10n.t(OrbitL10n.Common.guideClose)) { model.closeMacAssistant() }
            }
            .padding(.leading, 14)
            .padding(.trailing, 10)
            .frame(height: 51)
            OrbitTokens.Palette.borderSubtle.frame(height: 1)
            AssistantBody(store: store)
        }
        .background(OrbitTokens.Palette.bgRaised)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("assistant-panel")
    }

    private var historyLabel: String {
        let unread = HelpAskLogic.unreadCount(store.panel.unread)
        return unread == 0 ? l10n.t(OrbitL10n.Common.guideHistory)
            : l10n.t(OrbitL10n.Common.guideHistoryUnread, ["count": .number(unread)])
    }
}

/// An 18pt glyph in a 30pt square, filled only under the pointer or while its list is shown.
private struct AssistantHeadButton: View {
    let glyph: SessionHeaderLineIcon.Glyph
    let label: String
    var on = false
    var unread = false
    let action: () -> Void
    @State private var hovering = false

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: 6, style: .continuous)
        Button(action: action) {
            SessionHeaderLineIcon(glyph: glyph)
                .foregroundStyle(OrbitTokens.Palette.text1)
                .frame(width: 30, height: 30)
                .background(shape.fill(hovering || on ? OrbitTokens.Palette.bgHover : Color.clear))
                .overlay(alignment: .topTrailing) { if unread { AssistantUnreadDot().padding(2) } }
                .contentShape(shape)
        }
        .buttonStyle(.plain)
        .onHover { hovering = $0 }
        .help(label)
        .accessibilityLabel(label)
        .accessibilityAddTraits(on ? .isSelected : [])
    }
}
#endif
