import XCTest
@testable import OrbitKit

/// Unit and wiring checks for the redesigned new-session engine picker:
/// - anchored `.popover` on macOS and regular-width iPad (no modal `.sheet` with dead whitespace)
/// - fitted bottom `.sheet` kept on compact iPhone
/// - inline Cursor CLI short reasons (`Not installed →`) vs. wrapped long reasons (`Not signed in, sign in →`)
/// - `+ Connect a provider…` action row and transient post-switch confirmation pill under the hero.
final class NewSessionEnginePopoverTests: XCTestCase {

    private func choice(slug: String, label: String, hasProvider: Bool = true,
                        unavailable: String? = nil, fixEngine: String? = nil,
                        regionBlocked: Bool = false) -> EngineChoice {
        let provider: ProviderChoice? = hasProvider
            ? ProviderChoice(slug: slug, label: label, kind: .login, brandKey: slug, modelLabel: "Default",
                             unavailable: unavailable, fixEngine: fixEngine, regionBlocked: regionBlocked)
            : nil
        return EngineChoice(slug: slug, label: label, brandKey: slug,
                            providers: provider.map { [$0] } ?? [], provider: provider,
                            unavailable: unavailable, fixEngine: fixEngine, regionBlocked: regionBlocked)
    }

    func testCursorShortReasonsStayInlineAndLongReasonsWrapBelow() {
        let notInstalled = choice(slug: CursorRuntime.engine, label: "Cursor CLI",
                                  unavailable: "Not installed", fixEngine: CursorRuntime.engine)
        XCTAssertEqual(SessionProviderChoices.engineReasonText(notInstalled), "Not installed →")
        let zh = OrbitL10n(.zhHans)
        XCTAssertEqual(SessionProviderChoices.engineReasonText(notInstalled, l10n: zh), "\(zh.t(OrbitL10n.Settings.runnerEngineNotInstalled)) →")
        XCTAssertFalse(SessionProviderChoices.engineReasonBelowName(notInstalled))

        let updateRunner = choice(slug: CursorRuntime.engine, label: "Cursor CLI",
                                  unavailable: "Update runner", fixEngine: CursorRuntime.engine)
        XCTAssertEqual(SessionProviderChoices.engineReasonText(updateRunner), "Update runner →")
        XCTAssertFalse(SessionProviderChoices.engineReasonBelowName(updateRunner))

        let unsupportedPlatform = choice(slug: CursorRuntime.engine, label: "Cursor CLI",
                                         unavailable: "Not supported here", fixEngine: nil)
        XCTAssertEqual(SessionProviderChoices.engineReasonText(unsupportedPlatform), "Not supported here")
        XCTAssertFalse(SessionProviderChoices.engineReasonBelowName(unsupportedPlatform))

        let notSignedIn = choice(slug: CursorRuntime.engine, label: "Cursor CLI",
                                 unavailable: "Not signed in", fixEngine: CursorRuntime.engine)
        XCTAssertEqual(SessionProviderChoices.engineReasonText(notSignedIn), "Not signed in, sign in →")
        XCTAssertTrue(SessionProviderChoices.engineReasonBelowName(notSignedIn))

        let unsupportedVersion = choice(slug: CursorRuntime.engine, label: "Cursor CLI",
                                        unavailable: "Unsupported version", fixEngine: CursorRuntime.engine)
        XCTAssertEqual(SessionProviderChoices.engineReasonText(unsupportedVersion), "Unsupported version →")
        XCTAssertTrue(SessionProviderChoices.engineReasonBelowName(unsupportedVersion))
    }

    func testOtherEngineReasonsAndSwitchNote() {
        let dshNoKey = choice(slug: "dsh", label: "DeepSeek Harness", hasProvider: false,
                              unavailable: DshRuntime.connectKey, fixEngine: DshRuntime.connectFix)
        XCTAssertEqual(SessionProviderChoices.engineReasonText(dshNoKey), "\(DshRuntime.connectKey) →")
        let zh = OrbitL10n(.zhHans)
        XCTAssertEqual(SessionProviderChoices.engineReasonText(dshNoKey, l10n: zh), "\(zh.t(OrbitL10n.Sessions.pickerConnectDeepSeek)) →")
        XCTAssertNotEqual(DshRuntime.connectKey, zh.t(OrbitL10n.Sessions.pickerConnectDeepSeek))
        XCTAssertTrue(SessionProviderChoices.engineReasonBelowName(dshNoKey))

        let opencodeMissing = choice(slug: "opencode", label: "OpenCode",
                                     unavailable: "Not installed", fixEngine: "opencode")
        XCTAssertEqual(SessionProviderChoices.engineReasonText(opencodeMissing), "Not installed →")
        XCTAssertFalse(SessionProviderChoices.engineReasonBelowName(opencodeMissing))

        let regionBlocked = choice(slug: "claude", label: "Claude Code",
                                   unavailable: ClaudeRegionCopy.CLAUDE_REGION_NOT_SUPPORTED,
                                   fixEngine: "claude", regionBlocked: true)
        XCTAssertEqual(SessionProviderChoices.engineReasonText(regionBlocked),
                       ClaudeRegionCopy.CLAUDE_REGION_NOT_SUPPORTED)

        XCTAssertEqual(SessionProviderChoices.engineSwitchNote(engineLabel: "Codex", agentName: "tea-cli"),
                       "Switched to Codex · saved as tea-cli’s default")
    }

    func testNewSessionUsesAnchoredPopoverOnMacAndRegularIPad() throws {
        let identity = try source("src/macos/OrbitApp/Sources/OrbitApp/Views/AgentIdentity.swift")
        XCTAssertTrue(identity.contains("struct EnginePickerPresentation: ViewModifier"))
        XCTAssertTrue(identity.contains("content.popover(isPresented: $isPresented, arrowEdge: .bottom)"))
        XCTAssertTrue(identity.contains("if horizontalSizeClass == .regular"))
        XCTAssertTrue(identity.contains("struct EngineSwitchPopover: View"))
        XCTAssertTrue(identity.contains("Connect a provider…"))
        XCTAssertFalse(identity.contains("idealHeight: 520"), "hardcoded tall macOS sheet frame is gone")

        let agents = try source("src/macos/OrbitApp/Sources/OrbitApp/Views/AgentsView.swift")
        XCTAssertTrue(agents.contains(".modifier(EnginePickerPresentation("))
        XCTAssertTrue(agents.contains("onConnectProvider: { openURL(draft.webConnectProviderURL()) }"))
        XCTAssertTrue(agents.contains("SessionProviderChoices.engineSwitchNote("))
        XCTAssertTrue(agents.contains("engine-switch-note"))
        XCTAssertFalse(agents.contains(".sheet(isPresented: $showEnginePicker)"),
                       "NewSessionView delegates presentation to EnginePickerPresentation, not a bare sheet")

        let console = try source("src/macos/OrbitApp/Sources/OrbitApp/ConsoleModel.swift")
        XCTAssertTrue(console.contains("func webConnectProviderURL() -> URL"))
        XCTAssertTrue(console.contains("settings/providers/new"))
    }

    private func source(_ relative: String) throws -> String {
        var directory = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            let file = directory.appendingPathComponent(relative)
            if FileManager.default.fileExists(atPath: file.path) {
                return try String(contentsOf: file, encoding: .utf8)
            }
            directory.deleteLastPathComponent()
        }
        XCTFail("Missing file: \(relative)")
        throw CocoaError(.fileReadNoSuchFile)
    }
}
