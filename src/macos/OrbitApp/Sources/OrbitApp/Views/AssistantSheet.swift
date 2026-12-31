#if os(iOS)
import OrbitKit
import SwiftUI

extension View {
    /// Hosts the Orbit Assistant over whichever shell is showing: the drawer's ✦ opens it, on iPhone and in the iPad's
    /// sidebar, which is the same drawer.
    func assistantSheet(_ model: AppModel) -> some View { modifier(AssistantSheetHost(model: model)) }
}

private struct AssistantSheetHost: ViewModifier {
    let model: AppModel

    func body(content: Content) -> some View {
        let open = model.assistant?.panel.isOpen == true
        content
            .sheet(isPresented: Binding(get: { open }, set: { if !$0 { model.closeAssistant() } })) {
                if let store = model.assistant { AssistantSheet(store: store) }
            }
            // A card's Open in Settings, or an answer's link there: one sheet makes way for the other.
            .onChange(of: model.settingsPresented) { _, shown in if shown { model.closeAssistant() } }
    }
}

/// The assistant as a full-height sheet (docs/mocks/assistant-native, section 2; its head docs/mocks/assistant-history 02 ③):
/// back, Share and past conversations, in the round buttons the app's chat sheet uses, over the body it shares with the
/// Mac's panel.
private struct AssistantSheet: View {
    @Environment(\.l10n) private var l10n
    @Environment(AppModel.self) private var model
    let store: AssistantStore

    var body: some View {
        let panel = store.panel
        VStack(spacing: 0) {
            HStack(spacing: 10) {
                headButton("chevron.left", l10n.t(OrbitL10n.Common.guideClose)) {
                    if panel.showsHistory { Task { await panel.showHistory(false) } } else { model.closeAssistant() }
                }
                .keyboardShortcut(.cancelAction)
                HStack(spacing: 8) {
                    AssistantMark()
                    Text(l10n.t(OrbitL10n.Common.guideTitle))
                        .font(.headline)
                        .foregroundStyle(AssistantInk.text1)
                        .lineLimit(1)
                        .minimumScaleFactor(0.6)
                        .accessibilityAddTraits(.isHeader)
                }
                Spacer(minLength: 0)
                if panel.askID != nil {
                    headButton("square.and.arrow.up", l10n.t(OrbitL10n.Sessions.listShareEllipsis)) { store.sharing = true }
                }
                headButton("clock.arrow.circlepath", panel.historyLabel(l10n), on: panel.showsHistory, unread: !panel.unread.isEmpty) {
                    // The card needs the room the keyboard has.
                    UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
                    Task { await panel.showHistory(!panel.showsHistory) }
                }
            }
            .padding(.horizontal, 16)
            .padding(.top, 20)
            .padding(.bottom, 10)
            AssistantInk.borderSubtle.frame(height: 1)
            AssistantBody(store: store)
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("assistant-panel")
        // Why something did not go through is a toast, and the shell's own are under this sheet.
        .toastHost()
        .presentationDetents([.large])
        .presentationDragIndicator(.visible)
        .presentationBackground(AssistantInk.bgRaised)
        .modifier(AssistantSheetSizing())
        // A sheet reads the system's text size afresh: the app's cap (OrbitiOSApp) does not reach it.
        .dynamicTypeSize(...DynamicTypeSize.accessibility2)
    }

    private func headButton(_ symbol: String, _ label: String, on: Bool = false, unread: Bool = false,
                            action: @escaping () -> Void) -> some View {
        Button(action: action) {
            ChatSheetHeadDisc(systemImage: symbol)
                .background { if on { Circle().fill(Color.secondary.opacity(0.2)) } }
                .overlay(alignment: .topTrailing) { if unread { AssistantUnreadDot() } }
                .contentShape(Circle().inset(by: -5))
        }
        .buttonStyle(.plain)
        .accessibilityLabel(label)
        .accessibilityAddTraits(on ? .isSelected : [])
    }
}

/// On an iPad, as tall as the window lets a page be; the system's fitted form would be half that.
private struct AssistantSheetSizing: ViewModifier {
    func body(content: Content) -> some View {
        if #available(iOS 18.0, *) { content.presentationSizing(.page) } else { content }
    }
}
#endif
