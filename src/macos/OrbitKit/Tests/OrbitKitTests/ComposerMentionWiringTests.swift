import Foundation
import XCTest

/// Verifies the iOS `@` reference interaction wiring across `ConsoleModel`, `ComposerView`, and
/// `ComposerRefMenuView` (floating Liquid Glass popup, IME guard, TextKit 1 chips, atomic
/// Backspace, query-keyed session search, and send-time markdown materialization).
final class ComposerMentionWiringTests: XCTestCase {
    private func source(_ relative: String) throws -> String {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            let candidate = dir.appendingPathComponent(relative)
            if FileManager.default.fileExists(atPath: candidate.path) {
                return try String(contentsOf: candidate, encoding: .utf8)
            }
            dir = dir.deletingLastPathComponent()
        }
        throw NSError(domain: "ComposerMentionWiringTests", code: 1,
                      userInfo: [NSLocalizedDescriptionKey: "\(relative) not found"])
    }

    func testConsoleModelMaterializesReferencesAndKeysSessionSearchByQuery() throws {
        let model = try source("src/macos/OrbitApp/Sources/OrbitApp/ConsoleModel.swift")
        XCTAssertTrue(model.contains("ComposerReferences.materialize(text: source ?? composerText, refs: composerRefs)"))
        XCTAssertTrue(model.contains("guard mentionSessionHitsQuery == trimmed else { return [] }"))
        XCTAssertTrue(model.contains("func pickMention(_ row: ComposerRefMenuRow)"))
        XCTAssertTrue(model.contains("func chipPastedURL(_ pasted: String, host: String)"))
    }

    func testComposerViewWiresFloatingPopupIMESafetyAndAtomicBackspace() throws {
        let view = try source("src/macos/OrbitApp/Sources/OrbitApp/Views/ComposerView.swift")
        XCTAssertTrue(view.contains("ComposerRefMenuView("))
        XCTAssertTrue(view.contains(".offset(y: -(mentionCardHeight + 8))"))
        XCTAssertTrue(view.contains("final class ComposerChipLayoutManager: NSLayoutManager"))
        XCTAssertTrue(view.contains("if view.markedTextRange != nil"))
        XCTAssertTrue(view.contains("ComposerReferences.chipDeletionRange("))
        XCTAssertTrue(view.contains("override func paste(_ sender: Any?)"))
        XCTAssertTrue(view.contains("guard !mentionComposingIME, let token = openMention?.token"))
    }

    /// The Mac composer opens the same `@` menu (it was once iOS-only, so typing `@` did nothing),
    /// driven from the keyboard as on the web: ↑/↓ move, Return and Tab pick, Esc dismisses.
    func testMacComposerOpensMentionMenuWithKeyboard() throws {
        let view = try source("src/macos/OrbitApp/Sources/OrbitApp/Views/ComposerView.swift")
        let lines = view.components(separatedBy: "\n").map { $0.trimmingCharacters(in: .whitespaces) }
        let overlay = try XCTUnwrap(lines.firstIndex(of: "if let menu = openMention {"))
        XCTAssertNotEqual(lines[overlay - 1], "#if os(iOS)", "the `@` menu must not be iOS-only")
        for wire in [
            ".onKeyPress(.upArrow) { showMention ? moveMention(-1) : moveSlash(-1) }",
            ".onKeyPress(.downArrow) { showMention ? moveMention(1) : moveSlash(1) }",
            "isSuppressed: { showSlash || showMention },",
            "if pickHighlightedMention() { return .handled }",
            "if pickHighlightedMention() { return }",
            "mentionDismissed = mentionToken",
            "highlightedID: highlightedMentionID(in: rows),",
        ] {
            XCTAssertTrue(lines.contains(wire), wire)
        }
    }

    func testComposerRefMenuViewUsesLiquidGlassAndFontTokensOnly() throws {
        let menu = try source("src/macos/OrbitApp/Sources/OrbitApp/Views/ComposerRefMenuView.swift")
        XCTAssertTrue(menu.contains(".glassEffect(.regular, in: shape)"))
        XCTAssertTrue(menu.contains("ComposerReferences.highlightRange(in: title, query: query)"))
        XCTAssertFalse(menu.contains("system(size"), "ComposerRefMenuView must use Font.orbit* tokens")
    }

    /// Composer chips and inline message references match the web format: blue text after the
    /// kind's icon, with no pill background or border.
    func testReferenceRenderingUsesKindIconWithoutPill() throws {
        let composer = try source("src/macos/OrbitApp/Sources/OrbitApp/Views/ComposerView.swift")
        XCTAssertTrue(composer.contains("static func symbolImage(for kind: ComposerReferenceKind"))
        XCTAssertTrue(composer.contains(".foregroundColor: UIColor.clear"))
        let lmStart = try XCTUnwrap(composer.range(of: "private final class ComposerChipLayoutManager"))
        let lmEnd = try XCTUnwrap(composer.range(of: "private struct GrowingTextEditor"))
        let lmBody = String(composer[lmStart.lowerBound..<lmEnd.lowerBound])
        XCTAssertFalse(lmBody.contains("UIBezierPath(roundedRect:"), "ComposerChipLayoutManager must not draw a pill")

        let selectable = try source("src/macos/OrbitApp/Sources/OrbitApp/Views/Console/SelectableText.swift")
        XCTAssertTrue(selectable.contains("ComposerReferenceKind.from(url: link)"))
        XCTAssertTrue(selectable.contains("referenceIcon("))
        XCTAssertTrue(selectable.contains("referenceIconAttachment("))

        let proseChips = try source("src/macos/OrbitApp/Sources/OrbitApp/Views/ProseChips.swift")
        XCTAssertFalse(proseChips.contains("nsReferenceFill"), "ProseChips must not draw a pill for Orbit references")
        XCTAssertFalse(proseChips.contains("system(size"), "ProseChips must not use Font.system(size:)")
    }
}
