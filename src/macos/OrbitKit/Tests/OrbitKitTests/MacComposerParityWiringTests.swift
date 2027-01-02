import Foundation
import XCTest

/// Pins the macOS composer card's surface, 24pt corner-stop geometry, placeholder ink, `+` button,
/// and `Auto` mode pill to the web composer's CSS rules (`src/web/src/index.css`).
final class MacComposerParityWiringTests: XCTestCase {
    private func repoSource(_ relative: String) throws -> String {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            let candidate = dir.appendingPathComponent(relative)
            if FileManager.default.fileExists(atPath: candidate.path) {
                return try String(contentsOf: candidate, encoding: .utf8)
            }
            dir = dir.deletingLastPathComponent()
        }
        throw NSError(domain: "MacComposerParityWiringTests", code: 1,
                      userInfo: [NSLocalizedDescriptionKey: "\(relative) not found"])
    }

    private func slice(_ text: String, from start: String, to end: String) throws -> String {
        guard let s = text.range(of: start),
              let e = text.range(of: end, range: s.upperBound..<text.endIndex)
        else {
            throw NSError(domain: "MacComposerParityWiringTests", code: 2,
                          userInfo: [NSLocalizedDescriptionKey: "Markers \(start) .. \(end) not found"])
        }
        return String(text[s.lowerBound..<e.lowerBound])
    }

    func testMacComposerMatchesWebSurfaceAndShadow() throws {
        let css = try repoSource("src/web/src/index.css")
        let composer = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Views/ComposerView.swift")

        let cssBox = try slice(css, from: ".composer-box {", to: ".composer-box-shell {")
        XCTAssertTrue(cssBox.contains("border: 1px solid var(--border-subtle);"))
        XCTAssertTrue(cssBox.contains("border-radius: 24px;"))
        XCTAssertTrue(cssBox.contains("background: var(--bg-raised);"))
        XCTAssertTrue(cssBox.contains("box-shadow: var(--panel-shadow);"))

        let surface = try slice(composer, from: "composerCardSurface(", to: "#if os(iOS)\n/// Whether the composer card's glass")
        XCTAssertTrue(surface.contains("shape.fill(OrbitTokens.Palette.bgRaised)"),
                      "macOS composer fills with web --bg-raised")
        XCTAssertTrue(surface.contains(".shadow(color: .black.opacity(0.04), radius: 1, y: 1)"),
                      "macOS composer uses web --panel-shadow instead of a heavy focus-growing drop shadow")

        XCTAssertFalse(css.contains(".composer-box:focus-within"), "web composer keeps its border on focus")
        XCTAssertTrue(composer.contains(".strokeBorder(OrbitTokens.Palette.borderSubtle, lineWidth: 1)"),
                      "macOS composer border is web --border-subtle, focused or not")
    }

    func testTouchComposerKeepsItsBorderAndShadowOnFocus() throws {
        let composer = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Views/ComposerView.swift")

        XCTAssertTrue(composer.contains(".strokeBorder(Color.primary.opacity(0.10), lineWidth: 1)"),
                      "iPhone and iPad composer border is the same focused or not")
        XCTAssertTrue(composer.contains(".shadow(color: .black.opacity(0.06), radius: 4, y: 1.5)"),
                      "iPhone and iPad composer shadow is the same focused or not")
    }

    func testMacComposerAlignsTextAttachmentsAndPlusTo24ptCornerStop() throws {
        let css = try repoSource("src/web/src/index.css")
        let composer = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Views/ComposerView.swift")

        XCTAssertTrue(css.contains("padding: 12px 23px 2px;"), "web text starts at 24px (1px border + 23px)")
        XCTAssertTrue(css.contains("padding: 4px 13.43px 7px;"), "web toolbar places + ink left edge at 24px")
        XCTAssertTrue(css.contains("padding: 12px 23px 0;"), "web attachments start at 24px")

        let inputSection = try slice(composer, from: "inputField", to: "toolbar\n")
        XCTAssertTrue(inputSection.contains(".padding(.horizontal, 23)"))
        XCTAssertTrue(inputSection.contains(".padding(.top, 15)"))
        XCTAssertTrue(inputSection.contains(".padding(.bottom, 5)"))

        let toolbarSection = try slice(composer, from: "private var toolbar: some View {", to: "private var contextActions:")
        XCTAssertTrue(toolbarSection.contains(".padding(.horizontal, 14.5)"))
        XCTAssertTrue(toolbarSection.contains(".padding(.top, 4)"))
        XCTAssertTrue(toolbarSection.contains(".padding(.bottom, 8)"))

        let attachments = try slice(composer, from: "struct ComposerAttachmentsView: View {", to: "private func attachmentChip(")
        XCTAssertTrue(attachments.contains(".padding(.horizontal, 24)"))
    }

    func testMacComposerPlaceholderPlusAndModePillMatchWeb() throws {
        let composer = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Views/ComposerView.swift")
        let typography = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Views/Typography.swift")

        XCTAssertTrue(composer.contains("prompt: Text(boxFocused ? placeholder : \"\").foregroundStyle(OrbitTokens.Palette.composerPlaceholder)"),
                      "macOS composer placeholder uses web's quiet grey when focused and an overlay when unfocused")
        XCTAssertTrue(composer.contains("MacMenuIconTrigger(systemImage: \"plus\", isOpen: isOpen, size: 32, cornerRadius: 16,"),
                      "macOS + button uses a circular 32pt trigger like web's border-radius: 50%")
        XCTAssertTrue(composer.contains("private let addGlyphFont: Font = .orbitComposerPlus"))
        // Scaled with the app text size (⌘+ / ⌘−), 16pt at the default scale.
        XCTAssertTrue(typography.contains("static var orbitComposerPlus: Font { .system(size: OrbitTextScale.points(16), weight: .light) }"))

        let modeMenu = try slice(composer, from: "private struct MacComposerModeMenuView: View {", to: "struct ComposerView: View {")
        XCTAssertTrue(modeMenu.contains(".padding(.horizontal, 13)"))
        XCTAssertTrue(modeMenu.contains("RoundedRectangle(cornerRadius: 6, style: .continuous)"))
        XCTAssertTrue(modeMenu.contains("OrbitTokens.Palette.bgHover"))
        XCTAssertFalse(modeMenu.contains("Color.orange"), "open mode pill stays neutral text2 instead of flashing orange")
    }

    func testMacComposerMachinePillHugsWidthInsteadOfExpandingAndMatchesWebGap() throws {
        let css = try repoSource("src/web/src/index.css")
        let picker = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Views/WorkspaceMachinePicker.swift")

        let toolbarCSS = try slice(css, from: ".composer-toolbar {", to: ".composer-toolbar .orbit-select")
        XCTAssertTrue(toolbarCSS.contains("gap: 4px;"))

        let pill = try slice(picker, from: "struct ComposerMachinePill: View {", to: "private struct MaxWidthLayout: Layout {")
        XCTAssertFalse(pill.contains(".frame(maxWidth: 224)"),
                       "SwiftUI .frame(maxWidth:) expands up to 224pt and centres short labels away from Auto")
        XCTAssertTrue(pill.contains("MaxWidthLayout(maxWidth: 224)"),
                      "machine pill must hug short labels and cap long ones at 224pt")
        XCTAssertTrue(pill.contains(".padding(.leading, -4)"),
                      "machine pill compensates for the toolbar's 8pt HStack spacing to match web's 4px gap")
    }

    func testMacSessionAndNewSessionComposerBandsShareIdenticalSideRoom() throws {
        let composer = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Views/ComposerView.swift")
        let console = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Views/Console/ConsoleView.swift")
        let agents = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Views/AgentsView.swift")

        XCTAssertTrue(composer.contains("static let sessionComposerExtraSide: CGFloat = 5"),
                      "conversation pane adds 5pt to ComposerBand's 16pt gutter on macOS (21pt total)")
        let helper = try slice(composer, from: "func sessionComposerSideRoom()", to: "func fadesIntoComposerBand()")
        XCTAssertTrue(helper.contains("padding(.horizontal, .sessionComposerExtraSide)"))

        let consoleBand = try slice(console, from: "private func bandMembers(", to: "private func handoffPress(")
        XCTAssertTrue(consoleBand.contains(".sessionComposerSideRoom()"),
                      "live session composer band applies shared sessionComposerSideRoom")
        XCTAssertFalse(consoleBand.contains(".padding(.horizontal, 5)"),
                       "live session band must not hard-code unshared horizontal padding")

        let draftView = try slice(agents, from: "struct NewSessionView: View {", to: ".task(id: app.coordinatorDraftIntent)")
        XCTAssertTrue(draftView.contains(".sessionComposerSideRoom()"),
                      "new-session composer band applies the same sessionComposerSideRoom so switching never drifts")
    }
}
