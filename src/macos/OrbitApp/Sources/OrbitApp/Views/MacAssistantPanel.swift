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

    var body: some View {
        let open = model.macAssistantOpen
        let label = model.assistant?.panel.entranceLabel(l10n) ?? l10n.t(OrbitL10n.Common.guideTitle)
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
        .task { await model.followAssistantUpdates() }
    }
}

/// The assistant in the Mac's right-hand column: its head, in the session header's glyphs, over the shared body
/// (docs/mocks/assistant-history 02). The sidebar's ✦ and Esc close it; where the sidebar does not show the ✦, a back arrow does.
struct MacAssistantPanel: View {
    @Environment(AppModel.self) private var model
    @Environment(\.l10n) private var l10n
    @Environment(\.macSidebarCollapsed) private var sidebarHidden
    let store: AssistantStore

    private var entranceHidden: Bool { sidebarHidden || model.selectedSection == .settings || model.selectedSection == .runners }

    var body: some View {
        let panel = store.panel
        VStack(spacing: 0) {
            HStack(spacing: 6) {
                if entranceHidden {
                    AssistantHeadButton(label: l10n.t(OrbitL10n.Common.guideClose)) {
                        SessionHeaderLineIcon(glyph: .back)
                    } action: { model.closeMacAssistant() }
                }
                AssistantMark()
                Text(l10n.t(OrbitL10n.Common.guideTitle))
                    .font(.orbitProse.weight(.semibold))
                    .foregroundStyle(OrbitTokens.Palette.text1)
                    .lineLimit(1)
                    .accessibilityAddTraits(.isHeader)
                Spacer(minLength: 8)
                if panel.askID != nil {
                    AssistantHeadButton(label: l10n.t(OrbitL10n.Sessions.listShareEllipsis)) {
                        SessionHeaderShareIcon()
                    } action: { store.sharing = true }
                }
                AssistantHeadButton(label: panel.historyLabel(l10n), on: panel.showsHistory, unread: !panel.unread.isEmpty) {
                    SessionHeaderLineIcon(glyph: .history)
                } action: { Task { await panel.showHistory(!panel.showsHistory) } }
            }
            .padding(.leading, entranceHidden ? 8 : 14)
            .padding(.trailing, 10)
            .frame(height: 51)
            OrbitTokens.Palette.borderSubtle.frame(height: 1)
            AssistantBody(store: store)
        }
        .background(OrbitTokens.Palette.bgRaised)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("assistant-panel")
    }
}

/// An 18pt glyph in a 30pt square, filled only under the pointer, and as a circle while its card is up.
private struct AssistantHeadButton<Glyph: View>: View {
    let label: String
    var on = false
    var unread = false
    @ViewBuilder let glyph: () -> Glyph
    let action: () -> Void
    @State private var hovering = false

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: on ? 15 : 6, style: .continuous)
        Button(action: action) {
            glyph()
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
