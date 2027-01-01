import XCTest

/// The Orbit Assistant on iPhone and iPad (docs/mocks/assistant-native, section 2), read as text because OrbitApp does not
/// compile on Linux: where its entrance is and when, and that closing the sheet drops nothing. What the panel keeps and
/// reads is `HelpAskPanelModelTests`'.
final class AssistantSheetWiringTests: XCTestCase, WiringTestCase {
    func testTheEntranceIsLeftOfSettingsAndOnlyWhereTheServerHasAnAssistant() throws {
        let shell = code(try appSource("Views/CompactShell.swift"))
        let bar = try slice(shell, from: "private var actionBar: some View {", to: "\n    }\n")
        let entrance = try XCTUnwrap(bar.range(of: "if model.assistantAvailable {\n                assistantButton"), "ungated, or gone")
        let settings = try XCTUnwrap(bar.range(of: "model.settingsPresented = true"))
        XCTAssertLessThan(entrance.lowerBound, settings.lowerBound)
        XCTAssertEqual(shell.components(separatedBy: "assistantButton").count, 3, "drawn once, behind that check")

        let store = code(try appSource("AssistantStore.swift"))
        XCTAssertTrue(store.contains("var assistantAvailable: Bool { HelpAskLogic.available("))
        let open = try slice(store, from: "func openAssistant() {", to: "\n    }")
        XCTAssertTrue(open.contains("guard assistantAvailable, let assistant else { return }"))
    }

    /// The words are the panel's and the images the store's, so neither goes with the sheet's views.
    func testClosingTheSheetKeepsTheDraft() throws {
        let store = code(try appSource("AssistantStore.swift"))
        let close = try slice(store, from: "func closeAssistant() {", to: "\n    }")
        XCTAssertTrue(close.contains("if let panel = assistant?.panel, panel.isOpen { panel.close() }"))
        XCTAssertTrue(store.contains("private var staged: [String: [PendingAttachment]]"))
        let composer = code(try appSource("Views/AssistantComposer.swift"))
        XCTAssertTrue(composer.contains("text: $panel.text"))
        XCTAssertTrue(composer.contains("store.images"))
    }

    /// The sheet covers the ✦, so its head has a back arrow, and no ✕ and no ＋ of its own (docs/mocks/assistant-history 02 ③).
    func testTheHeadIsBackShareAndPastConversations() throws {
        let sheet = code(try appSource("Views/AssistantSheet.swift"))
        let heads = sheet.components(separatedBy: "headButton(\"").dropFirst().map { $0.prefix { $0 != "\"" } }
        XCTAssertEqual(heads, ["chevron.left", "square.and.arrow.up", "clock.arrow.circlepath"])
        XCTAssertTrue(sheet.contains("if panel.askID != nil {\n                    headButton(\"square.and.arrow.up\""),
                      "a new conversation has nothing to share")
        let card = try slice(code(try appSource("Views/AssistantViews.swift")), from: "struct AssistantHistoryCard: View {", to: "\n}\n")
        XCTAssertTrue(card.contains("store.newConversation()"))
    }

    func testBothShellsHostTheSheetAndGoingToAPageClosesIt() throws {
        XCTAssertTrue(code(try repoSource("src/ios/Sources/OrbitiOSApp.swift")).contains(".assistantSheet(model)"))
        XCTAssertTrue(code(try appSource("Views/AssistantSheet.swift")).contains(".dynamicTypeSize(...DynamicTypeSize.accessibility2)"),
                      "the app's cap on the text size does not reach a sheet")
        let app = code(try appSource("AppModel.swift"))
        let presented = try slice(app, from: "var settingsPresented: Bool {", to: "\n    }")
        XCTAssertTrue(presented.contains("closeAssistant()"), "a page opened under the sheet would not be seen")
    }
}
