import Foundation
import XCTest

/// The wire between OrbitKit's rules for a key with no models and Fix with an agent (`KeyNoModels`, `KeyFix`)
/// and the iOS and macOS views that act on them (docs/mocks/provider-key-no-models,
/// docs/mocks/provider-connect-fix-with-agent).
///
/// SwiftUI does not exist on Linux, so the views are compiled only by the macOS and iOS builds; what they do
/// with the rules is asserted over their source, the way `RetrySendWiringTests` does.
final class KeyFixWiringTests: XCTestCase {

    private enum WiringError: Error, CustomStringConvertible {
        case missing(String)
        var description: String {
            "\(missingWhat) was not found. If it moved, move this check with it rather than deleting it."
        }
        private var missingWhat: String {
            switch self { case .missing(let what): return what }
        }
    }

    private static let app = "src/macos/OrbitApp/Sources/OrbitApp/"

    private func source(_ relative: String) throws -> String {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            let candidate = dir.appendingPathComponent(Self.app + relative)
            if FileManager.default.fileExists(atPath: candidate.path) {
                return try String(contentsOf: candidate, encoding: .utf8)
            }
            dir = dir.deletingLastPathComponent()
        }
        throw WiringError.missing(relative)
    }

    /// From a marker to the next occurrence of another, so a match elsewhere cannot answer for it.
    private func section(_ source: String, from: String, to: String) throws -> String {
        guard let start = source.range(of: from),
              let end = source.range(of: to, range: start.upperBound..<source.endIndex) else {
            throw WiringError.missing("\(from) … \(to)")
        }
        return String(source[start.lowerBound..<end.lowerBound])
    }

    private func assertInOrder(_ text: String, _ pieces: [String], file: StaticString = #filePath,
                               line: UInt = #line) {
        var from = text.startIndex
        for piece in pieces {
            guard let found = text.range(of: piece, range: from..<text.endIndex) else {
                return XCTFail("`\(piece)` missing, or out of order", file: file, line: line)
            }
            from = found.upperBound
        }
    }

    // MARK: a key with no models

    /// The composer's key is the one OrbitKit says has no model, on the engines that read the key's own list;
    /// Send stays off on it, and Return sends nothing but a local command.
    func testNothingIsSentOnAKeyWithNoModels() throws {
        let console = try source("ConsoleModel.swift")
        XCTAssertTrue(try section(console, from: "var noModelsKey: ConfiguredProvider? {", to: "}")
            .contains("KeyNoModels.shown(engine: engine, provider: provider, configured: configuredProviders)"))
        assertInOrder(try section(console, from: "var canSend: Bool {", to: "private var canSendAttachmentsAlone"),
                      ["if replyContext != nil { return true }", "if noModelsKey != nil { return false }",
                       "return availability != .blocked"])
        assertInOrder(try section(console, from: "func send(authoritative:", to: "if isDraft { await createDraftSession(); return }"),
                      ["if fromComposer, replyContext == nil, noModelsKey != nil,",
                       "!(ComposerHostCommand.commandName(in: text).map(ComposerHostCommand.isLocal) ?? false) { return }",
                       "if let command = ComposerHostCommand.commandName(in: text) {"])
        let addModel = try section(console, from: "func addModelURL(_ key: ConfiguredProvider) async -> URL {", to: "\n    }\n")
        XCTAssertTrue(addModel.contains("api.personalProviders()"), "the picker's rows carry no id")
        XCTAssertTrue(addModel.contains("return webKeyURL(id)"))
    }

    /// The chip names no model, the model menu lists none and offers to add one, the Provider rows say so, and
    /// the note under the composer has both ways out (board ②③④).
    func testTheComposerSaysSoWhereAModelWouldBe() throws {
        let composer = try source("Views/ComposerView.swift")
        XCTAssertTrue(try section(composer, from: "private var modelDisplayName: String {", to: "\n    }\n")
            .contains("if console.noModelsKey != nil { return KeyNoModels.configured(l10n) }"))
        let chip = try section(composer, from: "private var modelChipLabel: some View {", to: "private var chipEffortLabel")
        XCTAssertEqual(chip.components(separatedBy: "Text(chipModelName)").count - 1, 2, "the Mac's chip and the phone's")
        XCTAssertTrue(chip.contains("let nameInk = console.noModelsKey != nil ? OrbitTokens.Palette.warning : OrbitTokens.Palette.text1"),
                      "the Mac's chip names it in the warning colour")
        XCTAssertTrue(chip.contains(".foregroundStyle(console.noModelsKey != nil ? Color.orange : Color.primary)"),
                      "the phone's in the system's: OrbitTokens is the Mac's alone")

        let menu = try section(composer, from: "private var modelMenu: some View {", to: "private var modelDisplayName")
        let mac = try section(menu, from: "#if os(macOS)", to: "#else")
        assertInOrder(mac, ["if console.noModelsKey != nil {", "OrbitMenuAction(KeyNoModels.menuNote(l10n), disabled: true) {}",
                            "OrbitMenuAction(KeyNoModels.menuAddModel(l10n)) { addModel() }", "} else {", "for m in modelMenuItems"])
        let phone = try section(menu, from: "#else", to: "#endif")
        assertInOrder(phone, ["if console.noModelsKey != nil {", "ComposerWords.sentences(KeyNoModels.menuNote(l10n))",
                              "Button(KeyNoModels.menuAddModel(l10n)) { addModel() }", "} else {", "ForEach(modelMenuItems)"])

        XCTAssertTrue(composer.contains("subtitle: blocked ? words.reason(choice.unavailable ?? \"\", fix: fix)\n                    : noModels ? \"⚠ \\(KeyNoModels.configured(l10n))\" : nil,"),
                      "a Mac Provider row says the key has no models")
        XCTAssertTrue(composer.contains("accountRowLabel(words.name(choice), detail: \"⚠ \\(KeyNoModels.configured(l10n))\", selected: selected)"),
                      "a phone's Provider row says the key has no models")

        XCTAssertTrue(composer.contains("if let key = console.noModelsKey {\n                noModelsNote(key)\n            }"))
        let note = try section(composer, from: "private func noModelsNote(_ key: ConfiguredProvider) -> some View {",
                               to: ".accessibilityIdentifier(\"composer-no-models-note\")")
        assertInOrder(note, ["KeyNoModels.composerNote(key.label, l10n: l10n)", "Button(KeyNoModels.addModel(l10n)) { addModel() }",
                             "macProviderSubmenuNodes()", "KeyNoModels.useAnotherProvider",
                             "providerMenuItems", "KeyNoModels.useAnotherProvider"])
        XCTAssertTrue(composer.contains(".help(console.noModelsKey.map { KeyNoModels.sendHint($0.label, l10n: l10n) }"))
        XCTAssertTrue(try section(composer, from: "private func addModel() {", to: "\n    }\n")
            .contains("openURL(await console.addModelURL(key))"))
    }

    /// Every own key's page has Edit key on a phone, and the Mac's keys open the same form, which warns about a
    /// key with no model (board ⑤).
    func testTheKeysEditFormWarnsAboutAKeyWithNoModels() throws {
        let form = try source("Views/ProviderKeyEditSheet.swift")
        XCTAssertTrue(form.contains("if KeyNoModels.applies(to: key) {"))
        XCTAssertTrue(form.contains("Text(\"⚠ \" + l10n.t(OrbitL10n.Settings.providersNoModelsWarning))"))
        XCTAssertTrue(try source("Views/SettingsSheet.swift")
            .contains("edit: model.accounts.manages ? agents.keyEditActions(providerID, fix: { model.openKeyFix($0) }) : nil,"))
        let mac = try source("Views/SettingsMacPages.swift")
        let keysPage = try section(mac, from: "struct SettingsMacKeysPage: View {", to: "struct SettingsMacPoolsPage: View {")
        XCTAssertTrue(keysPage.contains("Button { editing = key } label: { row.contentShape(Rectangle()) }"))
        XCTAssertTrue(keysPage.contains(".providerKeyEditSheet($editing) { key in"))
        XCTAssertTrue(keysPage.contains("model.agents?.keyEditActions(id, fix: { model.openKeyFix($0) })"))
    }

    // MARK: Fix with an agent

    /// A new key is tested before it is saved; a failed test is one panel — Fix with an agent across the row,
    /// Save anyway under it as a link, and what the button does (board ②⑥).
    func testAFailedTestIsOnePanel() throws {
        let form = try source("Views/ProviderKeyEditSheet.swift")
        assertInOrder(try section(form, from: "private func submit() {", to: "private func persist("),
                      ["KeyFix.probeModel(key, picked: defaultModel)", "guard !newKey.isEmpty, !model.isEmpty else { return persist(edit) }",
                       "await actions.test(request)", "if answer.ok {", "persist(edit)",
                       "testFailure = TestFailure(message: answer.message, model: model)"])
        assertInOrder(try section(form, from: "private func failurePanel(_ failed: TestFailure) -> some View {", to: "private func header("),
                      ["Text(l10n.t(OrbitL10n.Settings.providersTestFailed))", "Text(failed.message)", "fixWithAgent(failed)",
                       "Text(l10n.t(OrbitL10n.Settings.providersFixWithAgent))",
                       ".buttonStyle(.borderedProminent)", "Button(l10n.t(OrbitL10n.Settings.providersSaveAnyway)) { saveAnyway() }",
                       "Text(l10n.t(OrbitL10n.Settings.providersFixWithAgentHelp))"])
    }

    /// Fix with an agent saves the key turned off, then hands the message over — which names the key and never
    /// holds it — once the form is gone; a New Session takes it into an empty draft, once, and never sends it.
    func testFixWithAnAgentSavesTheKeyOffAndPrefillsANewSession() throws {
        let form = try source("Views/ProviderKeyEditSheet.swift")
        let fix = try section(form, from: "private func fixWithAgent(_ failed: TestFailure) {", to: "private func testAndEnable() {")
        assertInOrder(fix, ["slug: key.slug", "savedOff: true", "KeyFix.prompt(facts, secrets: [apiKey])",
                            "if let edit = changes(enabled: false), let reason = await actions.save(edit) {", "return",
                            "actions.fix(handoff)", "dismiss()"])
        XCTAssertTrue(form.contains("deferred.fix = { handoff in pendingFix = { actions.fix(handoff) } }"),
                      "the New Session opens once the sheet is gone")

        let app = try source("AppModel.swift")
        assertInOrder(try section(app, from: "func openKeyFix(_ handoff: KeyFixHandoff) {", to: "\n    }\n"),
                      ["keyFixHandoff = handoff", "settingsPresented = false", "newSessionInCurrentAgent()"])

        let agents = try source("Views/AgentsView.swift")
        let newSession = try section(agents, from: "struct NewSessionView: View {", to: "private func leaveCoordinatorIntent(")
        XCTAssertTrue(newSession.contains("if let fix = app.keyFixHandoff { keyFixStrip(fix) }"))
        XCTAssertTrue(newSession.contains(".task(id: app.keyFixHandoff) { adoptKeyFix() }"))
        let adopt = try section(newSession, from: "private func adoptKeyFix() {", to: "\n    }\n")
        assertInOrder(adopt, ["draft.composerText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return }",
                              "draft.composerText = fix.text", "app.keyFixHandoff = nil"])
        XCTAssertFalse(adopt.contains("send("), "the message is the owner's to send")
        assertInOrder(try section(newSession, from: "private func keyFixStrip(_ fix: KeyFixHandoff) -> some View {", to: "\n    }\n"),
                      ["KeyFix.ready(fix.label, l10n: l10n)", "Button(KeyFix.useIt(l10n)) {", "draft.composerText = fix.text",
                       "app.keyFixHandoff = nil", "Button(KeyFix.dismiss(l10n)) { app.keyFixHandoff = nil }"])
    }

    /// Test and enable turns a key that is off back on only once the key the server holds passes; a failure is the
    /// same panel (board ⑤).
    func testTestAndEnableTurnsTheKeyOnOnlyWhenTheStoredKeyPasses() throws {
        let form = try source("Views/ProviderKeyEditSheet.swift")
        XCTAssertTrue(form.contains("if key.enabled == false && !enabled {\n                        Button(l10n.t(OrbitL10n.Settings.providersTestAndEnable)) { testAndEnable() }"))
        assertInOrder(try section(form, from: "private func testAndEnable() {", to: "private extension View {"),
                      ["await actions.testStored()", "guard answer.ok else {",
                       "testFailure = TestFailure(message: answer.message, model: answer.model)", "return",
                       "enabled: true", "await actions.save(on)"])
        let agents = try source("AgentsModel.swift")
        let actions = try section(agents, from: "func keyEditActions(_ id: String", to: "private static func testAnswer(")
        XCTAssertTrue(actions.contains("api.testProvider(request)"))
        XCTAssertTrue(actions.contains("api.testPersonalProvider(id)"))
    }
}
