import Foundation
import XCTest
@testable import OrbitKit

/// Regression guards for macOS desktop Wiki parity with the web client:
///
/// 1. `WikiArticleLogic.plainWords` strips inline markdown backticks and bold markers from leads/titles.
/// 2. The macOS directory column (`WikiContentsColumn` + `WikiContentsRows` + `WikiDocContentsRows`) uses a
///    sticky plain-styled space picker, 32pt hover/active rows, a divider under Activity, real health-alarm dots
///    (never tied to the waiting count), active Activity highlighting, active scrolled section highlighting,
///    live Share pill, and no trailing chevrons or row separators on document rows.
/// 3. The macOS Wiki Home (`MacWikiHomePage`) hides the inline search bar (relying on ⌘K), renders bordered
///    category cards in a responsive 1/2-column grid at 1100pt, and strips markdown from leads via `plainWords`.
/// 4. Reading pages (`MacWikiReadingViews`) center prose at 760pt and Browse/Index/Plan at 880pt with clickable
///    breadcrumbs, 2-column Browse sections, horizontal A–Z jump bar, and no phone Contents button.
/// 5. Entry and Run views open as 560pt slide-over drawers over the underlying page (`WikiDetailPane`), while
///    Settings, Trash and Review take the full panel (`MacPagePanel.pageOnly`) with breadcrumbs back.
/// 6. The ⌘K palette (`SessionSearchView`) searches wiki entries across spaces alongside sessions.
final class MacWikiWebParityWiringTests: XCTestCase {
    private struct SourceMissing: Error, CustomStringConvertible {
        let path: String
        var description: String { "\(path) wasn't found above this test." }
    }

    private func repoSource(_ relative: String) throws -> String {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            let candidate = dir.appendingPathComponent(relative)
            if FileManager.default.fileExists(atPath: candidate.path) {
                return try String(contentsOf: candidate, encoding: .utf8)
            }
            dir.deleteLastPathComponent()
        }
        throw SourceMissing(path: relative)
    }

    private func slice(_ text: String, from start: String, to end: String,
                       file: StaticString = #filePath, line: UInt = #line) throws -> String {
        let lower = try XCTUnwrap(text.range(of: start), "no `\(start)`", file: file, line: line)
        let upper = try XCTUnwrap(text.range(of: end, range: lower.upperBound..<text.endIndex),
                                  "no `\(end)` after `\(start)`", file: file, line: line)
        return String(text[lower.lowerBound..<upper.upperBound])
    }

    func testPlainWordsStripsInlineCodeAndBoldMarkers() {
        XCTAssertEqual(
            WikiArticleLogic.plainWords("Runs `app-build` with `--app_id` and **strict** validation."),
            "Runs app-build with --app_id and strict validation."
        )
        XCTAssertEqual(
            WikiArticleLogic.plainWords("Plain lead without markdown."),
            "Plain lead without markdown."
        )
    }

    func testMacDirectoryColumnMatchesWebRail() throws {
        let col = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Views/WikiContentsColumn.swift")
        XCTAssertTrue(col.contains("activityLit: model.nav.wikiActivityOnTop"),
                      "Activity row must highlight when Activity is active")
        XCTAssertTrue(col.contains("activityAlarm: activityAlarm(wiki)"),
                      "Activity alarm dot must come from maintenance health, not waiting count")
        XCTAssertTrue(col.contains("activeDocSection: wiki.activeDocSection"),
                      "Directory column must track and highlight the active scrolled section")
        XCTAssertTrue(col.contains("MacWikiLiveShareButton(title: \"Shared · Live\")"),
                      "Directory footer must show green Shared · Live pill when a share link is open")

        let picker = try slice(try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Views/WikiView.swift"),
                               from: "private func titled(", to: "private func menuRows(")
        XCTAssertTrue(picker.contains(".menuStyle(.button)") && picker.contains(".buttonStyle(.plain)"),
                      "macOS space picker must strip default NSPopUpButton grey pill chrome")
        XCTAssertTrue(picker.contains("MacWikiSpaceTrigger"),
                      "macOS space picker must show web hover background with trailing chevron")

        let docRows = try slice(try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Views/WikiDocView.swift"),
                                from: "private var macBody: some View {", to: "#endif\n}")
        XCTAssertFalse(docRows.contains("chevron.forward"),
                       "macOS directory document rows must not draw trailing chevrons")
        XCTAssertTrue(docRows.contains("activeSection?.slug == doc.slug && activeSection?.key == section.key"),
                      "macOS directory must highlight the currently visible section")

        let main = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Views/MainView.swift")
        XCTAssertTrue(main.contains("case .wiki: return (200, 248, 480)"),
                      "Wiki directory column width must match web WIKI_DIRECTORY_WIDTH (200..480, ideal 248)")
        XCTAssertTrue(main.contains("model.nav.wikiSettingsOnTop || model.nav.wikiTrashOnTop || model.nav.wikiReviewOnTop"),
                      "Settings, Trash and Review must hide the directory column on macOS")
    }

    func testMacWikiHomeUsesResponsiveCardGridAndPlainLeads() throws {
        let home = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Views/MacWikiHomePage.swift")
        XCTAssertTrue(home.contains("contentWidth >= 1100"),
                      "Wiki home must switch to 2 columns at 1100pt matching web @container wk-home")
        XCTAssertTrue(home.contains("WikiArticleLogic.plainWords(lead)"),
                      "Wiki home leads must strip markdown backticks and bold markers")
        XCTAssertFalse(home.contains("TextField("),
                       "macOS railed Wiki home must not show the phone inline search bar")
    }

    func testMacReadingManagementAndSearchParity() throws {
        let reading = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Views/MacWikiReadingViews.swift")
        XCTAssertTrue(reading.contains(".frame(maxWidth: 760, alignment: .leading)"),
                      "Document and article prose must cap at 760pt matching .wk-art-page")
        XCTAssertTrue(reading.contains(".frame(maxWidth: 880, alignment: .leading)"),
                      "Browse, A–Z index and Plan must cap at 880pt matching web reading pages")
        XCTAssertTrue(reading.contains("MacWikiAZBar("),
                      "macOS A–Z index must render the horizontal letter jump bar")
        XCTAssertTrue(reading.contains("MacDottedLeader()"),
                      "macOS Browse must render 2-column sections with dotted leaders")

        let screens = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Views/WikiScreens.swift")
        XCTAssertTrue(screens.contains("drawerOverUnderlying"),
                      "Entry and Run must open as 560pt slide-over drawers over the underlying page on macOS")
        XCTAssertTrue(screens.contains(".frame(maxWidth: 560, maxHeight: .infinity)"),
                      "Slide-over drawer width must match web 560px .wk-drawer")

        let search = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Views/SessionSearchView.swift")
        XCTAssertTrue(search.contains("searchAllSpaces(q)"),
                      "⌘K search palette must search wiki entries across spaces")
        XCTAssertTrue(search.contains("WikiPaletteSearchRow"),
                      "⌘K search palette must display Wiki hits above Sessions")
    }
}
