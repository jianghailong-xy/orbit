import Foundation
import XCTest
@testable import OrbitKit

/// The clients say the same words about what a version of evidence cites, and this reads the web's
/// `lib/evidenceFiles.ts` and `components/EvidenceFiles.tsx` to keep them saying them: nothing in a build
/// compares a Swift string with a TypeScript one. Both ends draw every word from the same catalog key
/// (`projects.evidence…`), so this compares the keys, and renders the English and the Simplified Chinese.
final class EvidenceFilesCopyParityTests: XCTestCase {

    private static let webCopy = "src/web/src/lib/evidenceFiles.ts"
    private static let webArea = "src/web/src/components/EvidenceFiles.tsx"
    private static let swiftCopy = "src/macos/OrbitKit/Sources/OrbitKit/App/EvidenceFiles.swift"

    private func source(_ relative: String) throws -> String {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            let candidate = dir.appendingPathComponent(relative)
            if FileManager.default.fileExists(atPath: candidate.path) {
                return try String(contentsOf: candidate, encoding: .utf8)
            }
            dir = dir.deletingLastPathComponent()
        }
        // A failure and not a skip: a check that quietly opts out reports green on exactly the day the
        // thing it watches went missing.
        XCTFail("\(relative) was not found above this test. If it moved, move this check with it.")
        return ""
    }

    private func assertContains(_ web: String, _ needle: String, _ what: String,
                                file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertTrue(web.contains(needle), "\(what) drifted: the web no longer has \(needle.debugDescription)",
                      file: file, line: line)
    }

    /// Every word the file area says, by the catalog key both ends draw it from.
    private static let keys = [
        "evidenceFilesHeading", "evidenceFilesTitle", "evidenceFilesExpiredMark", "evidenceFilesExpiredOnMark",
        "evidenceFileExpired", "evidenceFileExpiredOn", "evidenceFilesNoFolder", "evidenceFileDownload",
        "evidenceFileDownloadName", "evidenceFilesShowMore", "evidenceFileDownloadFailed", "evidenceReading",
        "evidenceFilesUnread", "evidenceFilePin", "evidenceFileUnpin", "evidenceFilePinned", "evidenceFilePinFailed",
        "evidenceFileUnpinFailed", "evidenceFileExpires", "evidenceFilePosition", "evidenceFileKindFile",
        "evidenceMore", "evidenceRevision", "evidenceFilesCount", "evidenceFilesShowing", "evidenceReportFailed",
        "evidenceReportSkipped", "evidenceReportTitle", "evidenceReportCounts",
    ]

    func testWebAndSwiftDrawTheSameCatalogKeys() throws {
        let web = try source(Self.webCopy) + source(Self.webArea)
        let swift = try source(Self.swiftCopy)
        for key in Self.keys {
            XCTAssertTrue(web.contains("'projects.\(key)'"), "the web's evidence files are missing projects.\(key)")
            XCTAssertTrue(swift.contains("OrbitL10n.Projects.\(key)"), "EvidenceFiles.swift is missing OrbitL10n.Projects.\(key)")
        }
    }

    /// The English the catalog gives: what this end showed before the words moved into it.
    func testTheEnglishWordsAreUnchanged() {
        XCTAssertEqual([EvidenceFiles.heading, EvidenceFiles.title, EvidenceFiles.expired, EvidenceFiles.fileExpired,
                        EvidenceFiles.noFolder, EvidenceFiles.download, EvidenceFiles.showMore,
                        EvidenceFiles.downloadFailed, EvidenceFiles.loading, EvidenceFiles.unread, EvidenceFiles.pin,
                        EvidenceFiles.unpin, EvidenceFiles.pinned, EvidenceFiles.pinFailed, EvidenceFiles.unpinFailed,
                        EvidenceFiles.reportFailed, EvidenceFiles.reportSkipped],
                       ["FILES", "Evidence files", "EXPIRED", "Expired", "Files", "Download", "Show more",
                        "Couldn't download the file", "Reading…", "The files could not be read just now.", "Pin",
                        "Unpin", "Pinned", "Couldn't pin the file", "Couldn't unpin the file", "Failed", "Skipped"])
        XCTAssertEqual(EvidenceFiles.more(7), "+7")
        XCTAssertEqual(EvidenceFiles.position(3, of: 8), "3 of 8")
        XCTAssertEqual(EvidenceFiles.downloadName("report.html"), "Download report.html")
        XCTAssertEqual(EvidenceFiles.reportNamesMore(7), "7 more")
        XCTAssertEqual(EvidenceFiles.revisionLine("7"), "Revision 7")
        XCTAssertEqual(EvidenceFiles.showing(7, of: 9), "Showing 7 of 9 files")
        XCTAssertEqual(EvidenceFiles.reportList("Failed", count: 7), "Failed · 7")
        XCTAssertEqual(EvidenceFiles.expires("not a date"), "Expires not a date")
        XCTAssertEqual(EvidenceFiles.expiredLine("not a date"), "Expired not a date")
        XCTAssertEqual(EvidenceFiles.expiredLine(nil), "Expired")
        let report = EvidenceTestReport(format: "playwright", total: 48, passed: 46, failed: 3, skipped: 2)
        XCTAssertEqual(EvidenceFiles.reportTitle(report), "Playwright report")
        XCTAssertEqual(EvidenceFiles.reportCounts(report), "46 passed · 3 failed · 2 skipped")
    }

    /// The same words for a reader who chose Simplified Chinese: the catalog's, not the English.
    func testTheWordsRenderInSimplifiedChinese() {
        let l10n = OrbitL10n(.zhHans)
        let zh = EvidenceFiles.Words(l10n)
        for (chinese, english) in [(zh.heading, EvidenceFiles.heading), (zh.title, EvidenceFiles.title),
                                   (zh.fileExpired, EvidenceFiles.fileExpired), (zh.download, EvidenceFiles.download),
                                   (zh.showMore, EvidenceFiles.showMore), (zh.unread, EvidenceFiles.unread),
                                   (zh.pin, EvidenceFiles.pin), (zh.pinned, EvidenceFiles.pinned),
                                   (zh.reportFailed, EvidenceFiles.reportFailed)] {
            XCTAssertNotEqual(chinese, english)
        }
        XCTAssertEqual(zh.title, l10n.t(OrbitL10n.Projects.evidenceFilesTitle))
        XCTAssertEqual(EvidenceFiles.position(3, of: 8, l10n: l10n),
                       l10n.t(OrbitL10n.Projects.evidenceFilePosition, ["position": "3", "total": "8"]))
        XCTAssertEqual(EvidenceFiles.downloadName("a.html", l10n: l10n),
                       l10n.t(OrbitL10n.Projects.evidenceFileDownloadName, ["name": "a.html"]))
        XCTAssertEqual(EvidenceFiles.showing(7, of: 9, l10n: l10n),
                       l10n.t(OrbitL10n.Projects.evidenceFilesShowing, ["shown": "7", "total": "9"]))
        XCTAssertNotEqual(EvidenceFiles.showing(7, of: 9, l10n: l10n), EvidenceFiles.showing(7, of: 9))
        XCTAssertEqual(EvidenceFiles.expiredLine(nil, l10n: l10n), zh.fileExpired)
        let report = EvidenceTestReport(format: "junit", total: 3, passed: 1, failed: 1, skipped: 1)
        XCTAssertEqual(EvidenceFiles.reportTitle(report, l10n: l10n),
                       l10n.t(OrbitL10n.Projects.evidenceReportTitle, ["format": "JUnit"]))
        XCTAssertNotEqual(EvidenceFiles.reportCounts(report, l10n: l10n), EvidenceFiles.reportCounts(report))
        XCTAssertEqual(EvidenceFiles.reportLists(report, l10n: l10n).map(\.word), [zh.reportFailed, zh.reportSkipped])
        let file = EvidenceFile(id: "f", name: "README")
        XCTAssertEqual(EvidenceFiles.kind(file, l10n: l10n), l10n.t(OrbitL10n.Projects.evidenceFileKindFile))
        XCTAssertEqual(EvidenceFiles.groups([file], l10n: l10n).map(\.name), [zh.noFolder])
    }

    /// Four thumbnails and three names are a contract between the clients, not a judgment about width:
    /// the same evidence has to report the same `+5` on a phone and in a browser.
    func testTheNumbersMatch() throws {
        let web = try source(Self.webCopy)
        assertContains(web, "export const EVIDENCE_FILES_SHOWN = \(EvidenceFiles.shownOnCard);", "the thumbnails on a card")
        assertContains(web, "export const EVIDENCE_REPORT_NAMES_SHOWN = \(EvidenceFiles.reportNamesShown);",
                       "the failed names on a card")
        assertContains(web, "export const evidenceFilesMore = (rest: number): string => `+${rest}`;", "the +N tile")
        assertContains(web, "export const evidenceReportList = (word: string, count: number): string => `${word} · ${count}`;",
                       "a report's list heading")
    }

    func testAReportsNamesMatch() throws {
        let web = try source(Self.webCopy)
        assertContains(web, "{ playwright: 'Playwright', junit: 'JUnit' }", "the reports' own names")
        XCTAssertEqual(EvidenceFiles.reportFormat(EvidenceTestReport(format: "playwright", total: 0, passed: 0, failed: 0, skipped: 0)),
                       "Playwright")
        XCTAssertEqual(EvidenceFiles.reportFormat(EvidenceTestReport(format: "junit", total: 0, passed: 0, failed: 0, skipped: 0)),
                       "JUnit")
    }

    /// The headline's and the version line's shape: the pieces and their separator. The web's are built
    /// by `join(' · ')`, so they are compared by what the web writes for the two endings.
    func testTheLinesAreJoinedTheWayTheWebJoinsThem() throws {
        let web = try source(Self.webCopy)
        assertContains(web, "[t('projects.evidenceFilesHeading'), list.fileCount, ...listSize(list)].join(' · ')", "the headline")
        assertContains(web, "? t('projects.evidenceFilesExpiredMark')", "what a list that has all gone adds, with no date")
        assertContains(web, "t('projects.evidenceFilesExpiredOnMark', { date: evidenceExpiryDate(last, now, language).toUpperCase() })",
                       "and with the last date")
        assertContains(web, "[t('projects.evidenceFilesCount', { count: list.fileCount }), ...listSize(list)].join(' · ')",
                       "the count of files")
        assertContains(web, "`sha256 ${file.sha256.slice(0, 8)}`", "the digest's eight")
        assertContains(web, "`${size.width} × ${size.height}`", "a picture's size")
    }

    /// The one list of what may be drawn inline, kept at three ends. The images on the web's list are the
    /// images on this one, which is the whole of what a client may decode as a picture.
    func testTheRasterListIsTheWebs() throws {
        let web = try source("src/web/src/lib/userFile.ts")
        let start = try XCTUnwrap(web.range(of: "const OPENS_IN_BROWSER = new Set(["))
        let end = try XCTUnwrap(web.range(of: "]);", range: start.upperBound..<web.endIndex))
        let entries = try NSRegularExpression(pattern: #"'([^']+)'"#)
        let list = String(web[start.upperBound..<end.lowerBound])
        let types = entries.matches(in: list, range: NSRange(list.startIndex..., in: list)).map {
            String(list[Range($0.range(at: 1), in: list)!])
        }
        let images = types.filter { $0.hasPrefix("image/") }
        XCTAssertFalse(images.isEmpty)
        for type in images {
            XCTAssertTrue(EvidenceFiles.isRasterImage(type), "\(type) is drawn on the web and not here")
        }
        for type in types where !type.hasPrefix("image/") {
            XCTAssertFalse(EvidenceFiles.isRasterImage(type), "\(type) is on the web's list but no picture")
        }
    }

    /// The size rule: the web's own numbers, so 1024 is a kilobyte at both ends and no system formatter
    /// answers for it in the device's language.
    func testSizesFollowTheWebsRule() throws {
        let web = try source("src/web/src/lib/worktreeFile.ts")
        assertContains(web, "if (bytes < 1024) return `${bytes} B`;", "bytes")
        assertContains(web, "if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;", "kilobytes")
        assertContains(web, "if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;", "megabytes")
        assertContains(web, "return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;", "gigabytes")
    }
}
